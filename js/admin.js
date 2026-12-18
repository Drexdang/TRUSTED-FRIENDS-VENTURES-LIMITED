document.addEventListener('alpine:init', () => {
    Alpine.data('admin', () => ({
        users: [],
        newEmail: '',
        newPassword: '',
        equityOwners: ['Owner 1', 'Owner 2', 'Owner 3', 'Owner 4'],
        init() {
            this.loadUsers();
            this.loadEquityOwners();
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