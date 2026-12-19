document.addEventListener('alpine:init', () => {
    Alpine.data('admin', () => ({
        users: [],
        newEmail: '',
        newPassword: '',
        equityOwners: ['Owner 1', 'Owner 2', 'Owner 3', 'Owner 4'],
        emailReminderSettings: {
            enabled: false, fromName: 'Trusted Friends Ventures Limited',
            fromEmail: 'trustedfriendsventuresltd@gmail.com', replyTo: 'trustedfriendsventuresltd@gmail.com', ccEmails: [],
            companyName: 'Trusted Friends Ventures Limited',
            signature: 'Regards, Collections Department'
        },
        ccEmailsInput: '',
        sendingReminders: false,
        reminderDispatchResult: null,
        init() {
            this.loadUsers();
            this.loadEquityOwners();
            this.loadEmailReminderSettings();
        },
        async loadUsers() {
            const snapshot = await db.collection('users').get();
            this.users = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        },
        async loadEquityOwners() {
            const doc = await db.collection('settings').doc('equityOwners').get();
            if (doc.exists) {
                this.equityOwners = doc.data().owners || this.equityOwners;
            } else {
                await db.collection('settings').doc('equityOwners').set({ owners: this.equityOwners });
            }
        },
        async saveEquityOwners() {
            try {
                await db.collection('settings').doc('equityOwners').set({ owners: this.equityOwners });
                showToast('Equity contributors updated');
                window.dispatchEvent(new CustomEvent('equity-owners-updated'));
            } catch (error) {
                showToast('Error: ' + error.message, 'error');
            }
        },

        async loadEmailReminderSettings() {
            try {
                const snap = await db.collection('settings').doc('emailReminders').get();
                if (snap.exists) {
                    const data = snap.data();
                    this.emailReminderSettings = { ...this.emailReminderSettings, ...data };
                    if (!this.emailReminderSettings.fromEmail) this.emailReminderSettings.fromEmail = 'trustedfriendsventuresltd@gmail.com';
                    if (!this.emailReminderSettings.replyTo) this.emailReminderSettings.replyTo = 'trustedfriendsventuresltd@gmail.com';
                    this.ccEmailsInput = (data.ccEmails || []).join(', ');
                }
            } catch (error) {
                console.error('Unable to load email reminder settings:', error);
                showToast('Unable to load email reminder settings.', 'error');
            }
        },
        async sendOutstandingReminders() {
            if (this.sendingReminders) return;
            if (!confirm('Send an email reminder now to every eligible borrower with an outstanding loan balance? Each loan receives one 30-day, one 60-day and one 90-day reminder at most.')) return;
            this.sendingReminders = true;
            this.reminderDispatchResult = null;
            try {
                const functions = firebase.app().functions('africa-south1');
                const send = functions.httpsCallable('sendOutstandingLoanReminders');
                const response = await send({});
                this.reminderDispatchResult = response.data;
                showToast(`Reminder run completed: ${response.data.sent} sent, ${response.data.skipped} skipped, ${response.data.failed} failed.`);
            } catch (error) {
                console.error('Manual reminder dispatch failed:', error);
                showToast('Unable to send reminders: ' + (error.message || 'Unknown error'), 'error');
            } finally { this.sendingReminders = false; }
        },
        async saveEmailReminderSettings() {
            try {
                const email = String(this.emailReminderSettings.fromEmail || '').trim();
                if (!email) {
                    showToast('Enter a valid sender email address.', 'error');
                    return;
                }
                const ccEmails = String(this.ccEmailsInput || '').split(',')
                    .map(value => value.trim()).filter(Boolean);
                if (ccEmails.some(value => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))) {
                    showToast('One or more CC email addresses are invalid.', 'error');
                    return;
                }
                const payload = {
                    ...this.emailReminderSettings,
                    fromEmail: email,
                    replyTo: String(this.emailReminderSettings.replyTo || '').trim(),
                    ccEmails,
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
                    updatedBy: auth.currentUser ? auth.currentUser.uid : null
                };
                await db.collection('settings').doc('emailReminders').set(payload, { merge: true });
                this.emailReminderSettings = { ...this.emailReminderSettings, ...payload };
                showToast('Email reminder settings saved. Confirm that this sender address is authorised in Resend before sending.');
            } catch (error) {
                console.error('Saving reminder settings failed:', error);
                showToast('Unable to save email reminder settings: ' + error.message, 'error');
            }
        },
        async createUser() {
            const email = String(this.newEmail || '').trim().toLowerCase();
            const password = String(this.newPassword || '');
            if (!email || !password) {
                showToast('Email and password required', 'error');
                return;
            }
            if (password.length < 8) {
                showToast('Use a password with at least 8 characters.', 'error');
                return;
            }

            let secondaryAuth = null;
            try {
                // Create the account in a named secondary Firebase app so the
                // currently signed-in administrator is not signed out.
                const appName = 'trustedFriendsUserProvisioning';
                let secondaryApp = firebase.apps.find(app => app.name === appName);
                if (!secondaryApp) secondaryApp = firebase.initializeApp(firebaseConfig, appName);
                secondaryAuth = secondaryApp.auth();

                const userCred = await secondaryAuth.createUserWithEmailAndPassword(email, password);
                await db.collection('users').doc(userCred.user.uid).set({
                    uid: userCred.user.uid,
                    email,
                    role: 'staff',
                    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
                    createdBy: auth.currentUser ? auth.currentUser.uid : null
                });

                await secondaryAuth.signOut();
                showToast('User created. Your administrator session remains active.');
                this.newEmail = '';
                this.newPassword = '';
                await this.loadUsers();
            } catch (error) {
                if (secondaryAuth) {
                    try { await secondaryAuth.signOut(); } catch (signOutError) {
                        console.warn('Secondary account sign-out failed:', signOutError);
                    }
                }
                console.error('Admin user creation failed:', error);
                showToast('User creation failed: ' + (error.message || 'Unknown error'), 'error');
            }
        },
        async deleteUser(userId, userUid) {
            if (userId === auth.currentUser?.uid || userUid === auth.currentUser?.uid) {
                showToast('Cannot delete yourself', 'error');
                return;
            }
            if (!confirm('Delete this user?')) return;
            try {
                await db.collection('users').doc(userId).delete();
                showToast('User record deleted');
                this.loadUsers();
            } catch (error) {
                showToast(error.message, 'error');
            }
        }
    }));
});