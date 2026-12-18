# Loan penalty assessment and admin-triggered email reminders

## What it does
- The daily backend job assesses the 10% monthly charge on the then-current outstanding balance for eligible loans issued on/after 1 January 2027, after each completed 30-day overdue period.
- Email reminders are sent manually by an authorised administrator from **Admin → Outstanding Loan Email Reminders**.
- The button sends a simple reminder to eligible borrowers with an outstanding balance, a linked borrower record, and a saved email address, once the repayment is at least 30 days overdue.
- Each loan can receive at most one manually triggered reminder per Lagos calendar day. The administrator can run the button again on a later day.
- The email includes borrower name, loan reference, due date, days overdue, outstanding balance, and company sign-off.

## Configure borrower and sender details
1. Save each borrower's email address in the Borrowers register.
2. In Admin → Email Reminder Settings, enter the authorised Resend sender address. Set the reply-to address to the company's contact email if desired.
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
