# Loan penalty assessment and admin-triggered email reminders

## What it does
- The daily backend job assesses the 10% monthly charge on the then-current outstanding balance for eligible loans issued on/after 1 January 2027, after each completed 30-day overdue period.
- Email reminders are sent manually by an authorised administrator from **Admin → Outstanding Loan Email Reminders**.
- From 1 January 2027, the button scans all loans and selects borrowers with a positive outstanding balance and a linked borrower email, based on the repayment due date.
- 30–59 days overdue: first reminder. 60–89 days overdue: second reminder. 90+ days overdue: final reminder.
- Each loan can receive each milestone once. Repeated button clicks do not resend a milestone already sent. If an earlier stage was missed, the current applicable stage is sent; older missed stages are not sent in a burst.
- Each stage has its own saved subject and message template in `functions/index.js`, including borrower name, loan reference, due date, actual days overdue, outstanding balance, and company sign-off.
- The response reports total sent/skipped/failed and the number sent at each milestone.

## Configure borrower and sender details
1. Save each borrower's email address in the Borrowers register.
2. Admin → Email Reminder Settings defaults the sender and reply-to address to `trustedfriendsventuresltd@gmail.com`. The address is used as the requested company sender. Resend must authorise the sender identity; Resend generally requires a verified sending domain, so a Gmail address may be rejected. Do not assume delivery until the sender is accepted by Resend.
3. The company display name defaults to Trusted Friends Ventures Limited.

## One-time secure email provider setup
The Resend API key must be stored as a Firebase Functions secret named `RESEND_API_KEY`. A GitHub Actions repository secret is not automatically available to Firebase Functions. Do not paste the key into source code, Firestore, or this chat.

From the project root, run once:

```powershell
firebase login
firebase use loan-manager-72782
firebase functions:secrets:set RESEND_API_KEY
```

Paste the replacement key only into the secure terminal prompt. Do not reuse an API key that was previously pasted into chat. Resend must authorise the sender address; use a verified sender identity for real borrower emails.

## Deploy
The Functions deployment requires the Firebase project to have billing enabled as required by Cloud Functions.

```powershell
cd functions
npm install
cd ..
firebase deploy --only functions
```

After deployment, sign in as an administrator, open Admin, save the sender details, and use **Send Outstanding Loan Reminders**. The app displays sent, skipped, and failed counts.

## Duplicate protection and audit
Manual sends are logged in `emailReminderLogs` with a per-loan/per-day key. A repeated click on the same day will not send a second email for the same loan. Failed sends can be retried by pressing the button again.
