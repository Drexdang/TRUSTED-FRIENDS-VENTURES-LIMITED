document.addEventListener('alpine:init', () => {
    Alpine.data('reminders', () => ({
        overdueLoans: [],
        showReminders: false,
        loading: true,
        error: '',
        unsubscribeLoans: null,
        authChangedHandler: null,

        init() {
            // The navigation is mounted before login. Do not query Firestore
            // until Firebase confirms an authenticated user.
            this.authChangedHandler = event => {
                this.startListening(event.detail && event.detail.user);
            };
            window.addEventListener('auth-changed', this.authChangedHandler);
            this.startListening(auth.currentUser);
        },

        startListening(user) {
            if (this.unsubscribeLoans) {
                this.unsubscribeLoans();
                this.unsubscribeLoans = null;
            }
            this.overdueLoans = [];
            this.error = '';

            if (!user) {
                this.loading = false;
                return;
            }

            this.loading = true;
            this.unsubscribeLoans = db.collection('loans').onSnapshot(snapshot => {
                this.loading = false;
                this.error = '';
                const now = new Date();
                this.overdueLoans = snapshot.docs.map(doc => ({
                    id: doc.id,
                    ...doc.data()
                })).map(loan => ({
                    ...loan,
                    dueDate: this.getDueDate(loan)
                })).filter(loan => {
                    return Number(loan.balance || 0) > 0 &&
                        loan.dueDate instanceof Date &&
                        !Number.isNaN(loan.dueDate.getTime()) &&
                        now > loan.dueDate;
                }).sort((a, b) => a.dueDate - b.dueDate);
            }, error => {
                this.loading = false;
                this.error = error && error.code === 'permission-denied'
                    ? 'Access denied by Firestore rules. Verify the signed-in user has permission to read loans.'
                    : 'Unable to load reminders. Check your connection and database permissions.';
                console.error('Loan reminder listener failed:', error);
                this.overdueLoans = [];
            });
        },

        destroy() {
            if (this.unsubscribeLoans) this.unsubscribeLoans();
            if (this.authChangedHandler) {
                window.removeEventListener('auth-changed', this.authChangedHandler);
            }
        },

        toDate(value) {
            if (!value) return null;
            if (typeof value.toDate === 'function') return value.toDate();
            if (typeof value.seconds === 'number') return new Date(value.seconds * 1000);
            const date = new Date(value);
            return Number.isNaN(date.getTime()) ? null : date;
        },

        getDueDate(loan) {
            const startDate = this.toDate(loan.date);
            if (!startDate) return null;
            const dueDate = new Date(startDate);
            dueDate.setMonth(dueDate.getMonth() + Math.max(0, Number(loan.duration || 0)));
            return dueDate;
        },

        daysOverdue(dueDate) {
            const due = this.toDate(dueDate);
            if (!due) return 0;
            const today = new Date();
            const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
            const dueStart = new Date(due.getFullYear(), due.getMonth(), due.getDate());
            return Math.max(0, Math.floor((todayStart - dueStart) / 86400000));
        },

        formatDate(value) {
            const date = this.toDate(value);
            return date ? date.toLocaleDateString('en-NG') : '—';
        }
    }));
});
