# Loan penalty and email reminder service

## What it does
- Runs every day at 08:00 Africa/Lagos.
- Applies a 10% monthly charge to the then-current outstanding balance for loans issued on/after 1 January 2027, beginning after each completed 30-day overdue period. Repayments reduce the balance used for the next charge.
- Sends borrower email reminders at 30, 60 and 90 days after the repayment due date, only while a balance remains.
- Uses borrower email addresses stored in the Borrowers register.
- Records each reminder milestone in `emailReminderLogs` to prevent duplicate sends. Failed sends can be retried on the next scheduler run.
- Sends through the Resend Email API. No SMTP host, port, username or password is required.

## Where to enter email addresses
1. Add each borrower's email in **Borrowers → Add/Edit Borrower → Email Address (for automatic reminders)**.
2. Enter the company sender email, sender name, reply-to address and optional CC addresses in **Admin → Email Reminder Settings**.
3. Enable automatic reminders after the Resend API key and sender domain are configured.

The settings document is stored in Firestore at `settings/emailReminders`. Borrower addresses are stored in each `borrowers/{borrowerId}` document.

## Configure Resend securely
1. Create an account at https://resend.com.
2. In Resend, create an API key with sending permission. Verify the domain you intend to send from and configure the DNS records Resend supplies.
3. From the project root, run:

```powershell
firebase login
firebase use loan-manager-72782
firebase functions:secrets:set RESEND_API_KEY
```

When prompted, paste the Resend API key into the terminal. Do not put it in the application, source code, Firestore, GitHub, or this chat.

For initial testing, Resend's onboarding sender may be used only within the restrictions shown in your Resend account. For real borrower notifications, use a verified sender domain and an address on that domain.

## Deploy
The scheduled function requires the Firebase project to be on the Blaze (pay-as-you-go) plan because Cloud Scheduler / scheduled functions may incur charges.

```powershell
cd functions
npm install
cd ..
firebase deploy --only functions:processLoanReminders
```

After deployment, check Firebase Console → Functions and the function logs. In **Admin → Email Reminder Settings**, enter the verified sender address and enable reminders only after the API key is configured and a test delivery succeeds.

## Important accounting note
For 2027+ loans, the scheduled backend is the source of truth for monthly penalties. Do not manually add the same automatic penalty again. Each completed 30-day overdue period is charged once; the charge is 10% of the outstanding balance immediately before that period's charge.
