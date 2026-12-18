document.addEventListener('alpine:init', () => {
    Alpine.data('reminders', () => ({
        alertLoans: [],
        sourceLoans: [],
        showReminders: false,
        loading: true,
        error: '',
        unsubscribeLoans: null,
        authChangedHandler: null,
        refreshInterval: null,
        dueSoonDays: 7,

        init() {
            if (this.authChangedHandler) return;
            this.authChangedHandler = event => this.startListening(event.detail ? event.detail.user : null);
            window.addEventListener('auth-changed', this.authChangedHandler);
            this.startListening(auth.currentUser);
            // Re-evaluate dates because Firestore does not emit a snapshot when time alone passes.
            this.refreshInterval = window.setInterval(() => this.rebuildAlerts(), 60000);
        },

        startListening(user) {
            if (this.unsubscribeLoans) { this.unsubscribeLoans(); this.unsubscribeLoans = null; }
            this.sourceLoans = [];
            this.alertLoans = [];
            this.error = '';
            if (!user) { this.loading = false; return; }

            this.loading = true;
            this.unsubscribeLoans = db.collection('loans').onSnapshot(snapshot => {
                this.loading = false;
                this.error = '';
                this.sourceLoans = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
                this.rebuildAlerts();
            }, error => {
                this.loading = false;
                this.error = error && error.code === 'permission-denied'
                    ? 'Access denied: this account cannot read loan records. Check Firestore permissions.'
                    : 'Unable to load loan alerts. Check your connection and Firestore permissions.';
                console.error('Loan reminder listener failed:', error);
                this.alertLoans = [];
            });
        },

        destroy() {
            if (this.unsubscribeLoans) this.unsubscribeLoans();
            if (this.authChangedHandler) window.removeEventListener('auth-changed', this.authChangedHandler);
            if (this.refreshInterval) window.clearInterval(this.refreshInterval);
        },

        toDate(value) {
            if (!value) return null;
            if (typeof value.toDate === 'function') return value.toDate();
            if (typeof value.seconds === 'number') return new Date(value.seconds * 1000);
            const date = new Date(value);
            return Number.isNaN(date.getTime()) ? null : date;
        },

        getDueDate(loan) {
            const start = this.toDate(loan.date), months = Number(loan.duration);
            if (!start || !Number.isFinite(months) || months < 0) return null;
            const due = new Date(start.getFullYear(), start.getMonth(), start.getDate());
            const monthIndex = due.getMonth() + Math.floor(months);
            const year = due.getFullYear() + Math.floor(monthIndex / 12);
            const month = ((monthIndex % 12) + 12) % 12;
            const lastDay = new Date(year, month + 1, 0).getDate();
            due.setFullYear(year, month, Math.min(due.getDate(), lastDay));
            return due;
        },

        rebuildAlerts() {
            const today = new Date();
            const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
            const cutoff = new Date(todayStart);
            cutoff.setDate(cutoff.getDate() + this.dueSoonDays);
            this.alertLoans = this.sourceLoans.map(loan => {
                const dueDate = this.getDueDate(loan);
                const dueStart = dueDate ? new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate()) : null;
                return { ...loan, dueDate, balance: Number(loan.balance || 0), daysFromToday: dueStart ? Math.round((dueStart - todayStart) / 86400000) : null };
            }).filter(loan => loan.balance > 0.005 && loan.dueDate instanceof Date &&
                !Number.isNaN(loan.dueDate.getTime()) && loan.dueDate <= cutoff
            ).sort((a, b) => a.daysFromToday - b.daysFromToday);
        },

        isOverdue(loan) { return Number(loan.daysFromToday) < 0; },
        daysOverdue(loan) { return Math.max(0, -Number(loan.daysFromToday || 0)); },
        daysUntilDue(loan) { return Math.max(0, Number(loan.daysFromToday || 0)); },
        formatDate(value) {
            const date = this.toDate(value);
            return date ? date.toLocaleDateString('en-NG') : '—';
        }
    }));
});