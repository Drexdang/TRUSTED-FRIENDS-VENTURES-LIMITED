const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');


admin.initializeApp();
const db = admin.firestore();

const RESEND_API_KEY = defineSecret('RESEND_API_KEY');

// Loan issue dates are stored from date-only inputs in UTC. The policy cutoff is 1 Jan 2027.
const REMINDER_MILESTONES = [30, 60, 90];
const DAY_MS = 24 * 60 * 60 * 1000;

function asDate(value) {
  if (!value) return null;
  if (value.toDate) return value.toDate();
  if (value.seconds) return new Date(value.seconds * 1000);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function getDueDate(loan) {
  const issueDate = asDate(loan.date);
  const duration = Number(loan.duration);
  if (!issueDate || !Number.isFinite(duration) || duration < 0) return null;
  const due = new Date(issueDate);
  const day = due.getDate();
  due.setDate(1);
  due.setMonth(due.getMonth() + Math.floor(duration));
  const targetMonth = due.getMonth();
  due.setDate(Math.min(day, new Date(due.getFullYear(), targetMonth + 1, 0).getDate()));
  return due;
}

function isValidEmail(value) {
  const parts = String(value || '').trim().split('@');
  return parts.length === 2 && parts[0].length > 0 && parts[1].includes('.') && !parts[1].startsWith('.') && !parts[1].endsWith('.');
}

function money(value) {
  return '₦' + Number(value || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function buildReminderEmail({ borrowerName, loan, dueDate, daysOverdue, balance, settings, milestoneDays }) {
  const stages = {
    30: {
      subject: '30-Day Loan Repayment Reminder',
      opening: 'Our records indicate that your loan repayment is now 30 or more days overdue. We kindly ask you to regularise the account promptly.',
      action: 'Please contact our office as soon as possible if you have already paid or need to discuss a repayment arrangement.'
    },
    60: {
      subject: 'Second Notice: Loan Repayment 60 Days Overdue',
      opening: 'Our records show that your loan repayment remains outstanding and is now at least 60 days overdue. This is a second notice requesting your urgent attention.',
      action: 'Please make immediate arrangements to clear the outstanding balance or contact our office without delay to discuss resolution.'
    },
    90: {
      subject: 'Final Reminder: Loan Repayment 90+ Days Overdue',
      opening: 'Our records show that your loan repayment has remained outstanding for 90 days or more. This is a final reminder requesting immediate settlement or urgent contact with our office.',
      action: 'Please treat this notice as urgent and contact our office immediately to agree on settlement. If payment has already been made, kindly provide the payment details so our records can be updated.'
    }
  };
  const stage = stages[milestoneDays] || stages[30];
  const greeting = borrowerName || loan.names || 'Valued Customer';
  const reference = String(loan.sn ?? loan.id ?? 'N/A');
  const dueText = dueDate.toLocaleDateString('en-NG', { timeZone: 'Africa/Lagos' });
  const daysText = String(daysOverdue);
  const balanceText = money(balance);
  const company = settings.companyName || 'TRUSTED FRIENDS VENTURES LIMITED';
  const signoff = settings.signature || 'Regards, Collections Department';
  const text = [
    `Dear ${greeting},`, '',
    stage.opening, '',
    `Loan reference: ${reference}`,
    `Repayment due date: ${dueText}`,
    `Days overdue: ${daysText}`,
    `Outstanding balance: ${balanceText}`, '',
    stage.action, '',
    signoff, company
  ].join('\\n');
  const html = `<div style="font-family:Arial,sans-serif;line-height:1.65;color:#18352a;max-width:640px">
    <p>Dear ${escapeHtml(greeting)},</p>
    <p>${escapeHtml(stage.opening)}</p>
    <table cellpadding="9" cellspacing="0" style="border-collapse:collapse;border:1px solid #d9e5dd;width:100%">
      <tr><td style="border-bottom:1px solid #d9e5dd">Loan reference</td><td style="border-bottom:1px solid #d9e5dd"><b>${escapeHtml(reference)}</b></td></tr>
      <tr><td style="border-bottom:1px solid #d9e5dd">Repayment due date</td><td style="border-bottom:1px solid #d9e5dd"><b>${escapeHtml(dueText)}</b></td></tr>
      <tr><td style="border-bottom:1px solid #d9e5dd">Days overdue</td><td style="border-bottom:1px solid #d9e5dd"><b>${escapeHtml(daysText)}</b></td></tr>
      <tr><td>Outstanding balance</td><td><b>${escapeHtml(balanceText)}</b></td></tr>
    </table>
    <p>${escapeHtml(stage.action)}</p>
    <p>${escapeHtml(signoff)}<br><b>${escapeHtml(company)}</b></p>
  </div>`;
  return { subject: stage.subject, text, html };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

async function chargeMonthlyPenalty(loanRef, loan, daysOverdue) {
  const completedMonths = Math.floor(daysOverdue / 30);
  const alreadyCharged = Number(loan.penaltyMonthsCharged || 0);
  if (completedMonths <= alreadyCharged) return loan;

  return db.runTransaction(async tx => {
    const snap = await tx.get(loanRef);
    if (!snap.exists) return loan;
    const current = snap.data();
    const charged = Number(current.penaltyMonthsCharged || 0);
    const due = Number(current.balance || 0);
    if (completedMonths <= charged || due <= 0.005) return current;

    let balance = due;
    let penaltyAdded = 0;
    for (let month = charged; month < completedMonths; month++) {
      const charge = Math.round(balance * 0.10 * 100) / 100;
      penaltyAdded += charge;
      balance = Math.round((balance + charge) * 100) / 100;
    }
    const autoPenalty = Math.round((Number(current.auto_penalty || 0) + penaltyAdded) * 100) / 100;
    const gTotal = Math.round((Number(current.g_total || 0) + penaltyAdded) * 100) / 100;
    tx.update(loanRef, {
      auto_penalty: autoPenalty,
      total: Math.round((Number(current.total || 0) + penaltyAdded) * 100) / 100,
      g_total: gTotal,
      balance,
      penaltyMonthsCharged: completedMonths,
      lastPenaltyAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { ...current, auto_penalty: autoPenalty, g_total: gTotal, balance, penaltyMonthsCharged: completedMonths };
  });
}

exports.processLoanReminders = onSchedule({
  schedule: 'every day 08:00',
  timeZone: 'Africa/Lagos',
  region: 'africa-south1',
  secrets: [RESEND_API_KEY],
  retryCount: 2
}, async () => {
  const settingsSnap = await db.collection('settings').doc('emailReminders').get();
  const settings = settingsSnap.exists ? settingsSnap.data() : {};
  // Email delivery is now manual from Admin. The daily job remains only for penalty assessment.
  const emailReady = false;
  logger.info('Scheduled run is penalty-assessment only; use Admin → Send Outstanding Loan Reminders for email dispatch.');

  const snapshot = await db.collection('loans').get();
  const now = new Date();
  let sent = 0;
  let skipped = 0;

  for (const doc of snapshot.docs) {
    const loan = doc.data();
    const issueDate = asDate(loan.date);
    const dueDate = getDueDate(loan);
    if (!issueDate || issueDate.getTime() < Date.UTC(2027, 0, 1) || !dueDate) { skipped++; continue; }

    let balance = Number(loan.balance || 0);
    if (balance <= 0.005) { skipped++; continue; }

    const daysOverdue = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate())) / DAY_MS);
    if (daysOverdue < 30) { skipped++; continue; }

    const updatedLoan = await chargeMonthlyPenalty(doc.ref, loan, daysOverdue);
    balance = Number(updatedLoan.balance || 0);
    if (balance <= 0.005) { skipped++; continue; }

    if (!emailReady) { skipped++; continue; }
    const milestoneDays = REMINDER_MILESTONES.filter(day => daysOverdue >= day).pop();
    if (!milestoneDays) { skipped++; continue; }

    const logRef = db.collection('emailReminderLogs').doc(`${doc.id}_${milestoneDays}`);
    const logSnap = await logRef.get();
    if (logSnap.exists && logSnap.data().status !== 'failed') { skipped++; continue; }

    const borrowerId = loan.borrowerId;
    if (!borrowerId) { logger.warn('Loan has no linked borrower; reminder skipped.', { loanId: doc.id }); skipped++; continue; }
    const borrowerSnap = await db.collection('borrowers').doc(borrowerId).get();
    const borrower = borrowerSnap.exists ? borrowerSnap.data() : null;
    const to = String(borrower?.email || '').trim();
    if (!to) { logger.warn('Borrower has no email address; reminder skipped.', { loanId: doc.id }); skipped++; continue; }

    // Reserve the milestone before sending so overlapping scheduler runs cannot send duplicates.
    try {
      await db.runTransaction(async tx => {
        const existing = await tx.get(logRef);
        if (existing.exists && existing.data().status !== 'failed') throw new Error('REMINDER_ALREADY_RESERVED');
        tx.set(logRef, {
          loanId: doc.id, borrowerId, milestoneDays, recipient: to,
          status: 'sending', error: admin.firestore.FieldValue.delete(),
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      });
    } catch (e) {
      if (e.message === 'REMINDER_ALREADY_RESERVED') { skipped++; continue; }
      throw e;
    }

    try {
      const mail = buildReminderEmail({
        borrowerName: borrower.name || loan.names,
        loan: { ...loan, id: doc.id }, dueDate, daysOverdue, balance, settings
      });
      const payload = {
        from: settings.fromName ? `${settings.fromName} <${settings.fromEmail}>` : settings.fromEmail,
        to: [to],
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        reply_to: settings.replyTo || settings.fromEmail
      };
      const cc = Array.isArray(settings.ccEmails) ? settings.ccEmails.map(v => String(v).trim()).filter(Boolean) : [];
      if (cc.length) payload.cc = cc;
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${RESEND_API_KEY.value()}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(`Resend API ${response.status}: ${result.message || result.name || JSON.stringify(result)}`);
      }
      if (!result.id) throw new Error('Resend API returned no email ID.');
      await logRef.update({ status: 'sent', provider: 'resend', providerEmailId: result.id, sentAt: admin.firestore.FieldValue.serverTimestamp() });
      sent++;
    } catch (error) {
      await logRef.update({ status: 'failed', error: String(error.message || error), failedAt: admin.firestore.FieldValue.serverTimestamp() });
      logger.error('Loan reminder email failed.', { loanId: doc.id, milestoneDays, error });
    }
  }
  logger.info('Loan reminder run completed.', { sent, skipped });
});


// Admin-triggered 30/60/90-day reminder dispatch. One email per loan per milestone.
exports.sendOutstandingLoanReminders = onCall({
  region: 'africa-south1',
  secrets: [RESEND_API_KEY],
  timeoutSeconds: 540,
  memory: '512MiB'
}, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Please sign in first.');
  const userSnap = await db.collection('users').doc(request.auth.uid).get();
  const isAdmin = request.auth.token?.admin === true ||
    (userSnap.exists && String(userSnap.data().role || '').toLowerCase() === 'admin');
  if (!isAdmin) throw new HttpsError('permission-denied', 'Only an administrator can send borrower reminders.');

  const now = new Date();
  const lagosDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(now);
  // The reminder programme becomes active on 1 January 2027. Existing loans are included
  // when their repayment due dates have passed; loan issue date is not used as a filter.
  if (lagosDate < '2027-01-01') {
    throw new HttpsError('failed-precondition', 'Manual borrower reminders will be available from 1 January 2027.');
  }

  const settingsSnap = await db.collection('settings').doc('emailReminders').get();
  const settings = settingsSnap.exists ? settingsSnap.data() : {};
  const fromEmail = String(settings.fromEmail || 'trustedfriendsventuresltd@gmail.com').trim();
  if (!isValidEmail(fromEmail)) {
    throw new HttpsError('failed-precondition', 'The company sender email address is invalid.');
  }
  let apiKey;
  try { apiKey = RESEND_API_KEY.value(); } catch (_) { apiKey = ''; }
  if (!apiKey) throw new HttpsError('failed-precondition', 'The Resend API key has not been configured in Firebase.');

  const lagosTodayParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now).reduce((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = Number(part.value);
    return acc;
  }, {});
  const todayUtc = Date.UTC(lagosTodayParts.year, lagosTodayParts.month - 1, lagosTodayParts.day);

  const snapshot = await db.collection('loans').get();
  let sent = 0, skipped = 0, failed = 0;
  const failures = [];
  const stageCounts = { 30: 0, 60: 0, 90: 0 };

  for (const doc of snapshot.docs) {
    const loan = doc.data();
    const dueDate = getDueDate(loan);
    if (!dueDate) { skipped++; continue; }

    const balanceBefore = Number(loan.balance || 0);
    if (!Number.isFinite(balanceBefore) || balanceBefore <= 0.005) { skipped++; continue; }

    const dueDayUtc = Date.UTC(dueDate.getUTCFullYear(), dueDate.getUTCMonth(), dueDate.getUTCDate());
    const daysOverdue = Math.floor((todayUtc - dueDayUtc) / DAY_MS);
    if (daysOverdue < 30) { skipped++; continue; }

    // Use the highest currently applicable milestone. A loan gets 30, then 60, then 90+
    // notices at most once each; overdue loans are not emailed every day.
    const milestoneDays = daysOverdue >= 90 ? 90 : (daysOverdue >= 60 ? 60 : 30);
    const logRef = db.collection('emailReminderLogs').doc(`${doc.id}_${milestoneDays}`);

    const borrowerId = loan.borrowerId;
    if (!borrowerId) { skipped++; continue; }
    const borrowerSnap = await db.collection('borrowers').doc(borrowerId).get();
    const borrower = borrowerSnap.exists ? borrowerSnap.data() : null;
    const to = String(borrower?.email || '').trim();
    if (!to || !isValidEmail(to)) { skipped++; continue; }

    try {
      const reserved = await db.runTransaction(async tx => {
        const existing = await tx.get(logRef);
        if (existing.exists && existing.data().status !== 'failed') return false;
        tx.set(logRef, {
          loanId: doc.id, borrowerId, recipient: to, daysOverdue, milestoneDays,
          status: 'sending', source: 'admin_manual', sendDate: lagosDate,
          sender: fromEmail,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
        return true;
      });
      if (!reserved) { skipped++; continue; }

      // Apply any newly completed 30-day penalty period before stating the balance.
      const updatedLoan = await chargeMonthlyPenalty(doc.ref, loan, daysOverdue);
      const balance = Number(updatedLoan.balance || 0);
      if (balance <= 0.005) {
        await logRef.update({ status: 'skipped', reason: 'No outstanding balance' });
        skipped++;
        continue;
      }

      const mail = buildReminderEmail({
        borrowerName: borrower.name || borrower.fullName || loan.names,
        loan: { ...loan, id: doc.id }, dueDate, daysOverdue, balance, settings, milestoneDays
      });
      const payload = {
        from: settings.fromName
          ? `${settings.fromName} <${fromEmail}>`
          : fromEmail,
        to: [to],
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        reply_to: String(settings.replyTo || 'trustedfriendsventuresltd@gmail.com').trim()
      };
      const cc = Array.isArray(settings.ccEmails)
        ? settings.ccEmails.map(value => String(value).trim()).filter(Boolean)
        : [];
      if (cc.length) payload.cc = cc;

      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.id) {
        throw new Error(result.message || `Resend API error (${response.status})`);
      }
      await logRef.update({
        status: 'sent', provider: 'resend', providerEmailId: result.id,
        sentAt: admin.firestore.FieldValue.serverTimestamp()
      });
      sent++;
      stageCounts[milestoneDays]++;
    } catch (error) {
      failed++;
      failures.push({
        loan: String(loan.sn || doc.id),
        milestoneDays,
        message: String(error.message || error).slice(0, 180)
      });
      try {
        await logRef.set({
          status: 'failed', error: String(error.message || error),
          failedAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      } catch (_) {}
      logger.error('Manual loan reminder failed', { loanId: doc.id, milestoneDays, error });
    }
  }

  logger.info('Admin 30/60/90-day reminder dispatch completed', {
    sent, skipped, failed, stageCounts, sendDate: lagosDate, adminUid: request.auth.uid
  });
  return { sent, skipped, failed, stageCounts, sendDate: lagosDate, failures: failures.slice(0, 20) };
});
