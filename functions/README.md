# Loan penalty and email reminder service

## What it does
- Runs every day at 08:00 Africa/Lagos.
- Applies a 10% monthly charge to the then-current outstanding balance for loans issued on/after 1 January 2027, beginning after each completed 30-day overdue period. Repayments reduce the balance used for the next charge.
- Sends borrower email reminders at 30, 60 and 90 days after the loan repayment due date, only while a balance remains.
- Uses borrower email addresses stored in the Borrowers register.
- Records each reminder milestone in `emailReminderLogs` to prevent duplicate sends. Failed sends can be retried on the next scheduler run.

## Where to enter email addresses
1. Add each borrower's email in **Borrowers → Add/Edit Borrower → Email Address (for automatic reminders)**.
2. Enter the company sender email, sender name, reply-to address and optional CC addresses in **Admin → Email Reminder Settings**.
3. Enable automatic reminders only after the SMTP credentials have been configured and a test deployment has completed.

The settings document is stored in Firestore at `settings/emailReminders`. Borrower addresses are stored in each `borrowers/{borrowerId}` document.

## Secure SMTP setup
SMTP passwords must never be entered in the browser or stored in Firestore. Configure them as Firebase Functions secrets from a trusted terminal:

```powershell
firebase login
firebase use loan-manager-72782
firebase functions:secrets:set SMTP_HOST
firebase functions:secrets:set SMTP_PORT
firebase functions:secrets:set SMTP_USER
firebase functions:secrets:set SMTP_PASS
```

Enter the values when Firebase CLI prompts. For a typical authenticated SMTP provider, port 587 uses STARTTLS; port 465 uses implicit TLS. Use the provider's approved SMTP credentials or app password, not an ordinary mailbox password where app passwords are required.

## Deploy
The scheduled function requires the Firebase project to be on the Blaze (pay-as-you-go) plan because Cloud Scheduler / scheduled functions may incur charges.

```powershell
cd functions
npm install
cd ..
firebase deploy --only functions:processLoanReminders
```

After deployment, check Firebase Console → Functions for `processLoanReminders` and its logs. Do not turn on the Admin setting until the SMTP secrets and sender address are verified.

## Important accounting note
For 2027+ loans, the scheduled backend is the source of truth for monthly penalties. Do not manually add the same automatic penalty again. Each completed 30-day overdue period is charged once; the charge is 10% of the outstanding balance immediately before that period's charge.
