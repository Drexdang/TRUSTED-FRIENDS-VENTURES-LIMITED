document.addEventListener('alpine:init', () => {
    Alpine.data('installments', () => ({
        loans: [],
        payments: [],
        selectedLoanId: '',
        amount: '',
        paymentDate: new Date().toISOString().split('T')[0],
        reference: '',
        notes: '',
        search: '',
        startDate: '',
        endDate: '',
        personSearch: '',
        selectedPersonName: '',
        showPersonReport: false,
        saving: false,
        loading: true,
        unsubscribeLoans: null,
        unsubscribePayments: null,

        init() {
            this.unsubscribeLoans = db.collection('loans').orderBy('sn', 'asc').onSnapshot(snapshot => {
                this.loans = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
                this.loading = false;
            }, error => {
                this.loading = false;
                showToast('Unable to load loans: ' + error.message, 'error');
            });

            this.unsubscribePayments = db.collection('installments').orderBy('date', 'desc').onSnapshot(snapshot => {
                this.payments = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            }, error => {
                showToast('Unable to load installment account: ' + error.message, 'error');
            });
        },

        destroy() {
            if (this.unsubscribeLoans) this.unsubscribeLoans();
            if (this.unsubscribePayments) this.unsubscribePayments();
        },

        get selectedLoan() {
            return this.loans.find(loan => loan.id === this.selectedLoanId) || null;
        },

        get outstandingLoanSummaries() {
            return this.loanSummaries.filter(item => Number(item.outstanding || 0) > 0.005);
        },

        get personSearchResults() {
            const term = String(this.personSearch || '').trim().toLowerCase();
            if (term.length < 2) return [];
            const names = new Map();
            this.payments.forEach(payment => {
                const name = String(payment.customerName || '').trim();
                if (!name || !name.toLowerCase().includes(term)) return;
                if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
            });
            return Array.from(names.values()).sort((a, b) => a.localeCompare(b)).slice(0, 20);
        },

        get selectedPersonPayments() {
            const name = String(this.selectedPersonName || '').trim().toLowerCase();
            if (!name) return [];
            return this.payments.filter(payment =>
                String(payment.customerName || '').trim().toLowerCase() === name
            ).sort((a, b) => {
                const da = this.toDate(a.date), db = this.toDate(b.date);
                return (db ? db.getTime() : 0) - (da ? da.getTime() : 0);
            });
        },

        get selectedPersonTotal() {
            return this.selectedPersonPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
        },

        selectPersonReport(name) {
            this.selectedPersonName = String(name || '').trim();
            this.personSearch = this.selectedPersonName;
            this.showPersonReport = false;
        },

        clearPersonReport() {
            this.personSearch = '';
            this.selectedPersonName = '';
            this.showPersonReport = false;
        },

        previewPersonReport() {
            if (!this.selectedPersonName) return showToast('Search for and select a borrower first.', 'error');
            if (!this.selectedPersonPayments.length) return showToast('No installment payments were found for this borrower.', 'error');
            this.showPersonReport = true;
        },

        exportPersonCSV() {
            const rows = this.selectedPersonPayments;
            if (!rows.length) return showToast('No installment records to export.', 'error');
            const data = [
                ['Payment Date', 'Receipt No.', 'Loan SN', 'Customer', 'Amount (NGN)', 'Reference', 'Notes', 'Received By'],
                ...rows.map(p => [this.formatDate(p.date), p.receiptNo || p.id, p.loanSN || '', p.customerName || '', Number(p.amount || 0).toFixed(2), p.reference || '', p.notes || '', p.receivedByEmail || ''])
            ];
            const csv = data.map(row => row.map(value => this.escapeCsv(value)).join(',')).join(String.fromCharCode(13, 10));
            const blob = new Blob([String.fromCharCode(0xFEFF) + csv], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob), link = document.createElement('a');
            link.href = url;
            link.download = 'installment-statement-' + this.selectedPersonName.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.csv';
            document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
        },

        exportPersonPDF() {
            const rows = this.selectedPersonPayments;
            if (!rows.length) return showToast('No installment records to export.', 'error');
            if (!window.jspdf || !window.jspdf.jsPDF) return showToast('PDF library is unavailable. Use CSV export.', 'error');
            const doc = new window.jspdf.jsPDF({ orientation: 'landscape' });
            doc.setFontSize(16); doc.text('Trusted Friends Ventures Limited', 14, 15);
            doc.setFontSize(12); doc.text('Installment Payment Statement — ' + this.selectedPersonName, 14, 23);
            doc.setFontSize(9); doc.text('Generated: ' + new Date().toLocaleString('en-NG'), 14, 30);
            doc.text('Total received: ' + this.formatMoney(this.selectedPersonTotal) + ' | Transactions: ' + rows.length, 14, 36);
            if (typeof doc.autoTable !== 'function') return showToast('PDF table extension is unavailable. Use CSV export.', 'error');
            doc.autoTable({
                startY: 42,
                head: [['Date', 'Receipt', 'Loan SN', 'Amount', 'Reference', 'Notes', 'Received By']],
                body: rows.map(p => [this.formatDate(p.date), p.receiptNo || p.id, String(p.loanSN || ''), this.formatMoney(p.amount), p.reference || '', p.notes || '', p.receivedByEmail || '']),
                styles: { fontSize: 8 }, headStyles: { fillColor: [49, 46, 129] }
            });
            doc.save('installment-statement-' + this.selectedPersonName.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.pdf');
        },

        get filteredPayments() {
            const term = this.search.trim().toLowerCase();
            const start = this.startDate ? new Date(this.startDate + 'T00:00:00') : null;
            const end = this.endDate ? new Date(this.endDate + 'T23:59:59.999') : null;

            return this.payments.filter(payment => {
                const paymentDate = this.toDate(payment.date);
                if (start && (!paymentDate || paymentDate < start)) return false;
                if (end && (!paymentDate || paymentDate > end)) return false;
                if (!term) return true;
                return [
                    payment.customerName,
                    payment.loanSN,
                    payment.reference,
                    payment.receiptNo,
                    payment.receivedByEmail
                ].some(value => String(value || '').toLowerCase().includes(term));
            }).sort((a, b) => this.toDate(b.date) - this.toDate(a.date));
        },

        get filteredTotal() {
            return this.filteredPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
        },

        get allTimeTotal() {
            return this.payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
        },

        get totalOutstanding() {
            return this.loans.reduce((sum, loan) => sum + Math.max(Number(loan.balance || 0), 0), 0);
        },

        get loanSummaries() {
            return this.loans.map(loan => {
                const loanPayments = this.payments.filter(payment => payment.loanId === loan.id);
                const installmentPaid = loanPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
                const openingPaid = loan.opening_paid !== undefined
                    ? Number(loan.opening_paid || 0)
                    : Math.max(Number(loan.amt_remitted || 0) - installmentPaid, 0);
                return {
                    id: loan.id,
                    sn: loan.sn,
                    customerName: loan.names || '',
                    installmentPaid,
                    totalPaid: openingPaid + installmentPaid,
                    outstanding: Math.max(Number(loan.balance || 0), 0)
                };
            }).sort((a, b) => Number(a.sn || 0) - Number(b.sn || 0));
        },

        get selectedLoanBalance() {
            if (!this.selectedLoan) return 0;
            const loan = this.selectedLoan;
            const paid = Number(loan.amt_remitted || 0);
            const total = Number(loan.g_total ?? (
                Number(loan.amount || 0) + Number(loan.interest || 0) +
                Number(loan.admin_fees || 0) + Number(loan.auto_penalty || 0) +
                Number(loan.manual_penalty || 0)
            ));
            return Math.max(total - paid, 0);
        },

        toDate(value) {
            if (!value) return null;
            if (value.toDate) return value.toDate();
            if (value.seconds) return new Date(value.seconds * 1000);
            const parsed = new Date(value);
            return Number.isNaN(parsed.getTime()) ? null : parsed;
        },

        formatDate(value) {
            const date = this.toDate(value);
            return date ? date.toLocaleDateString('en-NG') : '';
        },

        formatMoney(value) {
            return '₦' + Number(value || 0).toLocaleString('en-NG', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            });
        },

        async recordPayment() {
            if (this.saving) return;
            const loan = this.selectedLoan;
            const paymentAmount = Number(this.amount);
            const date = new Date(this.paymentDate + 'T12:00:00');

            if (!loan) {
                showToast('Select a loan before recording a payment.', 'error');
                return;
            }
            if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
                showToast('Enter a payment amount greater than zero.', 'error');
                return;
            }
            if (!this.paymentDate || Number.isNaN(date.getTime())) {
                showToast('Enter a valid payment date.', 'error');
                return;
            }
            if (this.paymentDate > new Date().toISOString().split('T')[0]) {
                showToast('Payment date cannot be in the future.', 'error');
                return;
            }
            if (paymentAmount > this.selectedLoanBalance + 0.000001) {
                showToast('Payment exceeds the outstanding loan balance.', 'error');
                return;
            }

            this.saving = true;
            const loanRef = db.collection('loans').doc(loan.id);
            const paymentRef = db.collection('installments').doc();
            const user = auth.currentUser;

            try {
                await db.runTransaction(async transaction => {
                    const loanSnapshot = await transaction.get(loanRef);
                    if (!loanSnapshot.exists) throw new Error('The selected loan no longer exists.');

                    const currentLoan = loanSnapshot.data();
                    const previousInstallments = Number(currentLoan.installment_total || 0);
                    const openingPaid = currentLoan.opening_paid !== undefined
                        ? Number(currentLoan.opening_paid || 0)
                        : Math.max(Number(currentLoan.amt_remitted || 0) - previousInstallments, 0);
                    const paidBefore = openingPaid + previousInstallments;
                    const totalDue = Number(currentLoan.g_total ?? (
                        Number(currentLoan.amount || 0) + Number(currentLoan.interest || 0) +
                        Number(currentLoan.admin_fees || 0) + Number(currentLoan.auto_penalty || 0) +
                        Number(currentLoan.manual_penalty || 0)
                    ));
                    const outstanding = Math.max(totalDue - paidBefore, 0);

                    if (paymentAmount > outstanding + 0.000001) {
                        throw new Error('The amount is greater than the current outstanding balance. Refresh the page and try again.');
                    }

                    const newInstallmentTotal = Math.round((previousInstallments + paymentAmount) * 100) / 100;
                    const newPaidTotal = Math.round((openingPaid + newInstallmentTotal) * 100) / 100;
                    const newBalance = Math.max(Math.round((totalDue - newPaidTotal) * 100) / 100, 0);
                    const receiptNo = 'INS-' + paymentRef.id.slice(0, 10).toUpperCase();

                    transaction.set(paymentRef, {
                        receiptNo,
                        loanId: loan.id,
                        loanSN: currentLoan.sn ?? '',
                        customerName: currentLoan.names || '',
                        borrowerId: currentLoan.borrowerId || null,
                        amount: Math.round(paymentAmount * 100) / 100,
                        date: firebase.firestore.Timestamp.fromDate(date),
                        reference: this.reference.trim(),
                        notes: this.notes.trim(),
                        accountCode: 'LOAN-REPAYMENTS',
                        accountName: 'Loan Repayment Account',
                        receivedBy: user ? user.uid : null,
                        receivedByEmail: user ? (user.email || '') : '',
                        createdAt: firebase.firestore.FieldValue.serverTimestamp()
                    });

                    transaction.update(loanRef, {
                        opening_paid: openingPaid,
                        installment_total: newInstallmentTotal,
                        amt_remitted: newPaidTotal,
                        balance: newBalance,
                        overpayment: 0,
                        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                    });
                });

                if (typeof logAudit === 'function') {
                    try {
                        await logAudit('CREATE', 'installments', paymentRef.id, {
                            loanId: loan.id,
                            loanSN: loan.sn,
                            amount: paymentAmount
                        });
                    } catch (auditError) {
                        console.error('Installment audit logging failed:', auditError);
                        showToast('Payment saved, but the audit log could not be written. Notify the administrator.', 'error');
                    }
                }
                showToast('Installment payment saved successfully. A separate account entry has been created.');
                this.amount = '';
                this.reference = '';
                this.notes = '';
                this.paymentDate = new Date().toISOString().split('T')[0];
            } catch (error) {
                console.error('Installment payment failed:', error);
                showToast('Payment was not saved: ' + error.message, 'error');
            } finally {
                this.saving = false;
            }
        },

        escapeCsv(value) {
            const text = String(value ?? '');
            return '"' + text.replace(/"/g, '""') + '"';
        },

        exportCSV() {
            const rows = [
                ['Payment Date', 'Receipt No.', 'Loan SN', 'Customer', 'Amount (NGN)', 'Reference', 'Notes', 'Received By', 'Account'],
                ...this.filteredPayments.map(payment => [
                    this.formatDate(payment.date),
                    payment.receiptNo || payment.id,
                    payment.loanSN,
                    payment.customerName,
                    Number(payment.amount || 0).toFixed(2),
                    payment.reference || '',
                    payment.notes || '',
                    payment.receivedByEmail || '',
                    payment.accountName || 'Loan Repayment Account'
                ])
            ];
            const csv = rows.map(row => row.map(value => this.escapeCsv(value)).join(',')).join('\r\n');
            const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = 'trusted-friends-installment-account.csv';
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
        },

        exportPDF() {
            if (!this.filteredPayments.length) {
                showToast('There are no installment records to export.', 'error');
                return;
            }
            if (!window.jspdf || !window.jspdf.jsPDF) {
                showToast('PDF library is unavailable. Use CSV export instead.', 'error');
                return;
            }
            const doc = new window.jspdf.jsPDF({ orientation: 'landscape' });
            doc.setFontSize(16);
            doc.text('Trusted Friends Ventures Limited', 14, 15);
            doc.setFontSize(12);
            doc.text('Installment Account / Payment Register', 14, 23);
            doc.setFontSize(9);
            doc.text('Generated: ' + new Date().toLocaleString('en-NG'), 14, 30);
            doc.text('Filtered total received: ' + this.formatMoney(this.filteredTotal), 14, 36);
            const body = this.filteredPayments.map(payment => [
                this.formatDate(payment.date),
                payment.receiptNo || payment.id,
                String(payment.loanSN || ''),
                payment.customerName || '',
                this.formatMoney(payment.amount),
                payment.reference || '',
                payment.receivedByEmail || ''
            ]);
            if (typeof doc.autoTable === 'function') {
                doc.autoTable({
                    startY: 42,
                    head: [['Date', 'Receipt', 'Loan SN', 'Customer', 'Amount', 'Reference', 'Received By']],
                    body,
                    styles: { fontSize: 8 },
                    headStyles: { fillColor: [49, 46, 129] }
                });
            } else {
                showToast('PDF table extension is unavailable. Use CSV export instead.', 'error');
                return;
            }
            doc.save('trusted-friends-installment-account.pdf');
        }
    }));
});
