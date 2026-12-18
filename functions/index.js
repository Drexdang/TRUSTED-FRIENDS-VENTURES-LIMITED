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

function money(value) {
  return '₦' + Number(value || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function buildReminderEmail({ borrowerName, loan, dueDate, daysOverdue, balance, settings }) {
  const subject = `Loan repayment reminder — ${daysOverdue} days overdue`;
  const greeting = borrowerName || loan.names || 'Valued Customer';
  const body = [
    `Dear ${greeting},`,
    '',
    'This is a reminder that your loan repayment remains outstanding.',
    `Loan reference: ${loan.sn ?? loan.id}`,
    `Repayment due date: ${dueDate.toLocaleDateString('en-NG')}`,
    `Days overdue: ${daysOverdue}`,
    `Outstanding balance: ${money(balance)}`,
    '',
    'Please contact our office or make arrangements to settle the outstanding balance.',
    '',
    settings.signature || 'Regards,',
    settings.companyName || 'Trusted Friends Ventures Limited'
  ];
  return { subject, text: body.join('\n'), html: `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#18352a"><p>Dear ${escapeHtml(greeting)},</p><p>This is a reminder that your loan repayment remains outstanding.</p><table cellpadding="8" cellspacing="0" style="border-collapse:collapse"><tr><td>Loan reference</td><td><b>${escapeHtml(String(loan.sn ?? loan.id))}</b></td></tr><tr><td>Repayment due date</td><td><b>${dueDate.toLocaleDateString('en-NG')}</b></td></tr><tr><td>Days overdue</td><td><b>${daysOverdue}</b></td></tr><tr><td>Outstanding balance</td><td><b>${money(balance)}</b></td></tr></table><p>Please contact our office or make arrangements to settle the outstanding balance.</p><p>${escapeHtml(settings.signature || 'Regards,')}<br><b>${escapeHtml(settings.companyName || 'Trusted Friends Ventures Limited')}</b></p></div>` };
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
  const emailReady = settings.enabled === true && Boolean(settings.fromEmail && RESEND_API_KEY.value());
  if (!emailReady) {
    logger.info('Email delivery is disabled or Resend API key/sender address is not configured; scheduled penalty assessment will still run.');
  }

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


// Admin-triggered daily reminder dispatch. One email per loan per Lagos calendar day.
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

  const settingsSnap = await db.collection('settings').doc('emailReminders').get();
  const settings = settingsSnap.exists ? settingsSnap.data() : {};
  if (!settings.fromEmail) throw new HttpsError('failed-precondition', 'Set the authorised sender email in Admin → Email Reminder Settings.');
  let apiKey;
  try { apiKey = RESEND_API_KEY.value(); } catch (_) { apiKey = ''; }
  if (!apiKey) throw new HttpsError('failed-precondition', 'The Resend API key has not been configured in Firebase yet.');

  const now = new Date();
  const lagosDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const snapshot = await db.collection('loans').get();
  let sent = 0, skipped = 0, failed = 0;
  const failures = [];

  for (const doc of snapshot.docs) {
    const loan = doc.data();
    const issueDate = asDate(loan.date);
    const dueDate = getDueDate(loan);
    if (!issueDate || issueDate.getTime() < Date.UTC(2027, 0, 1) || !dueDate) { skipped++; continue; }

    const balanceBefore = Number(loan.balance || 0);
    if (balanceBefore <= 0.005) { skipped++; continue; }
    const today = new Date(now.toLocaleString('en-US', { timeZone: 'Africa/Lagos' }));
    const dueLocal = new Date(dueDate.toLocaleString('en-US', { timeZone: 'Africa/Lagos' }));
    const daysOverdue = Math.floor((Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - Date.UTC(dueLocal.getFullYear(), dueLocal.getMonth(), dueLocal.getDate())) / DAY_MS);
    if (daysOverdue < 30) { skipped++; continue; }

    const borrowerId = loan.borrowerId;
    if (!borrowerId) { skipped++; continue; }
    const borrowerSnap = await db.collection('borrowers').doc(borrowerId).get();
    const borrower = borrowerSnap.exists ? borrowerSnap.data() : null;
    const to = String(borrower?.email || '').trim();
    if (!to) { skipped++; continue; }

    const logRef = db.collection('emailReminderLogs').doc(`${doc.id}_manual_${lagosDate.replace(/-/g, '')}`);
    try {
      const reserved = await db.runTransaction(async tx => {
        const existing = await tx.get(logRef);
        if (existing.exists && existing.data().status !== 'failed') return false;
        tx.set(logRef, {
          loanId: doc.id, borrowerId, recipient: to, daysOverdue,
          status: 'sending', source: 'admin_manual', sendDate: lagosDate,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
        return true;
      });
      if (!reserved) { skipped++; continue; }

      // Apply any newly completed 30-day penalty period exactly once before stating the balance.
      const updatedLoan = await chargeMonthlyPenalty(doc.ref, loan, daysOverdue);
      const balance = Number(updatedLoan.balance || 0);
      if (balance <= 0.005) {
        await logRef.update({ status: 'skipped', reason: 'No outstanding balance' });
        skipped++;
        continue;
      }

      const mail = buildReminderEmail({
        borrowerName: borrower.name || loan.names,
        loan: { ...loan, id: doc.id }, dueDate, daysOverdue, balance, settings
      });
      const payload = {
        from: settings.fromName ? `${settings.fromName} <${settings.fromEmail}>` : settings.fromEmail,
        to: [to], subject: mail.subject, text: mail.text, html: mail.html,
        reply_to: settings.replyTo || settings.fromEmail
      };
      const cc = Array.isArray(settings.ccEmails) ? settings.ccEmails.map(v => String(v).trim()).filter(Boolean) : [];
      if (cc.length) payload.cc = cc;
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.id) throw new Error(result.message || `Resend API error (${response.status})`);
      await logRef.update({ status: 'sent', provider: 'resend', providerEmailId: result.id, sentAt: admin.firestore.FieldValue.serverTimestamp() });
      sent++;
    } catch (error) {
      failed++;
      failures.push({ loan: String(loan.sn || doc.id), message: String(error.message || error).slice(0, 180) });
      try { await logRef.set({ status: 'failed', error: String(error.message || error), failedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true }); } catch (_) {}
      logger.error('Manual loan reminder failed', { loanId: doc.id, error });
    }
  }
  logger.info('Admin manual reminder dispatch completed', { sent, skipped, failed, sendDate: lagosDate, adminUid: request.auth.uid });
  return { sent, skipped, failed, sendDate: lagosDate, failures: failures.slice(0, 20) };
});
