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

        getLoanOutstanding(loan) {
            if (!loan) return 0;
            const storedBalance = Number(loan.balance);
            if (loan.balance !== undefined && loan.balance !== null && Number.isFinite(storedBalance)) {
                return Math.max(storedBalance, 0);
            }
            const totalDue = Number(loan.g_total ?? (
                Number(loan.amount || 0) + Number(loan.interest || 0) +
                Number(loan.admin_fees || 0) + Number(loan.auto_penalty || 0) +
                Number(loan.manual_penalty || 0)
            ));
            const paid = loan.amt_remitted !== undefined && loan.amt_remitted !== null
                ? Number(loan.amt_remitted || 0)
                : Number(loan.opening_paid || 0) + Number(loan.installment_total || 0);
            return Math.max(totalDue - paid, 0);
        },

        get outstandingLoanSummaries() {
            return this.loanSummaries.filter(item => Number(item.outstanding) > 0.005);
        },

        get personSearchResults() {
            const term = String(this.personSearch || '').trim().toLocaleLowerCase();
            if (term.length < 2) return [];
            const names = new Map();
            this.loans.forEach(loan => {
                const name = String(loan.names || '').trim();
                if (name && name.toLocaleLowerCase().includes(term) && !names.has(name.toLocaleLowerCase())) {
                    names.set(name.toLocaleLowerCase(), name);
                }
            });
            return Array.from(names.values()).sort((a, b) => a.localeCompare(b)).slice(0, 30);
        },

        get selectedPersonLoans() {
            const name = String(this.selectedPersonName || '').trim().toLocaleLowerCase();
            if (!name) return [];
            return this.loans.filter(loan => String(loan.names || '').trim().toLocaleLowerCase() === name);
        },

        get selectedPersonPayments() {
            const name = String(this.selectedPersonName || '').trim().toLocaleLowerCase();
            if (!name) return [];
            const loanIds = new Set(this.selectedPersonLoans.map(loan => loan.id));
            return this.payments.filter(payment =>
                (payment.loanId && loanIds.has(payment.loanId)) ||
                String(payment.customerName || '').trim().toLocaleLowerCase() === name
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
            const typed = String(this.personSearch || '').trim();
            if (!this.selectedPersonName && typed) {
                const exact = this.loans.find(loan => String(loan.names || '').trim().toLocaleLowerCase() === typed.toLocaleLowerCase());
                if (exact) this.selectedPersonName = String(exact.names).trim();
                else if (this.personSearchResults.length === 1) this.selectedPersonName = this.personSearchResults[0];
            }
            if (!this.selectedPersonName) {
                showToast('Enter a borrower name and select a matching result.', 'error');
                return;
            }
            if (!this.selectedPersonPayments.length) {
                this.showPersonReport = false;
                showToast('No installment payments are recorded for this borrower.', 'error');
                return;
            }
            this.showPersonReport = true;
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
            return this.loans.reduce((sum, loan) => sum + this.getLoanOutstanding(loan), 0);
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
                    outstanding: this.getLoanOutstanding(loan)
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

        downloadStatementFile(blob, filename) {
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            link.remove();
            // Do not revoke immediately: some browsers need time to begin the download.
            window.setTimeout(() => URL.revokeObjectURL(url), 2000);
        },

        getPersonStatementFilename(extension) {
            const safeName = String(this.selectedPersonName || 'borrower')
                .normalize('NFKD')
                .replace(/[^a-z0-9]+/gi, '-')
                .replace(/^-+|-+$/g, '')
                .toLowerCase() || 'borrower';
            return 'installment-statement-' + safeName + '.' + extension;
        },

        exportPersonCSV() {
            if (!this.showPersonReport || !this.selectedPersonName) {
                showToast('Preview a borrower statement before downloading the CSV.', 'error');
                return;
            }
            const payments = this.selectedPersonPayments;
            if (!payments.length) {
                showToast('There are no installment payments to include in this statement.', 'error');
                return;
            }

            try {
                const rows = [
                    ['TRUSTED FRIENDS VENTURES LIMITED'],
                    ['Individual Borrower Installment Statement'],
                    ['Borrower', this.selectedPersonName],
                    ['Generated', new Date().toLocaleString('en-NG')],
                    ['Number of Payments', payments.length],
                    ['Total Received (NGN)', Number(this.selectedPersonTotal || 0).toFixed(2)],
                    [],
                    ['Payment Date', 'Receipt No.', 'Loan SN', 'Amount (NGN)', 'Reference', 'Received By', 'Notes']
                ];
                payments.forEach(payment => rows.push([
                    this.formatDate(payment.date),
                    payment.receiptNo || payment.id || '',
                    payment.loanSN || '',
                    Number(payment.amount || 0).toFixed(2),
                    payment.reference || '',
                    payment.receivedByEmail || '',
                    payment.notes || ''
                ]));
                rows.push([]);
                rows.push(['', '', 'TOTAL RECEIVED (NGN)', Number(this.selectedPersonTotal || 0).toFixed(2)]);

                const csv = rows.map(row => row.map(value => this.escapeCsv(value)).join(',')).join('\r\n');
                const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
                this.downloadStatementFile(blob, this.getPersonStatementFilename('csv'));
                showToast('Borrower statement CSV download started.');
            } catch (error) {
                console.error('Borrower installment CSV export failed:', error);
                showToast('Unable to download CSV: ' + (error && error.message ? error.message : 'Unknown error'), 'error');
            }
        },

        exportPersonPDF() {
            if (!this.showPersonReport || !this.selectedPersonName) {
                showToast('Preview a borrower statement before downloading the PDF.', 'error');
                return;
            }
            const payments = this.selectedPersonPayments;
            if (!payments.length) {
                showToast('There are no installment payments to include in this statement.', 'error');
                return;
            }
            if (!window.jspdf || typeof window.jspdf.jsPDF !== 'function') {
                showToast('PDF library did not load. Check your internet connection, refresh, and try again.', 'error');
                return;
            }

            try {
                const doc = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
                const pageWidth = doc.internal.pageSize.getWidth();
                doc.setFont('helvetica', 'bold');
                doc.setFontSize(16);
                doc.text('TRUSTED FRIENDS VENTURES LIMITED', 14, 16);
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(12);
                doc.text('Individual Borrower Installment Statement', 14, 24);
                doc.setFontSize(10);
                doc.text('Borrower: ' + this.selectedPersonName, 14, 32);
                doc.text('Generated: ' + new Date().toLocaleString('en-NG'), 14, 39);
                doc.text('Number of payments: ' + payments.length, 14, 46);
                doc.setFont('helvetica', 'bold');
                doc.text('Total received: NGN ' + Number(this.selectedPersonTotal || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), pageWidth - 14, 46, { align: 'right' });

                const body = payments.map(payment => [
                    this.formatDate(payment.date),
                    String(payment.receiptNo || payment.id || ''),
                    String(payment.loanSN || ''),
                    Number(payment.amount || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
                    String(payment.reference || ''),
                    String(payment.receivedByEmail || '')
                ]);
                if (typeof doc.autoTable !== 'function') {
                    showToast('PDF table extension did not load. Refresh the page and try again.', 'error');
                    return;
                }
                doc.autoTable({
                    startY: 53,
                    head: [['Payment Date', 'Receipt No.', 'Loan SN', 'Amount (NGN)', 'Reference', 'Received By']],
                    body,
                    foot: [[
                        { content: 'TOTAL RECEIVED', colSpan: 3, styles: { halign: 'right', fontStyle: 'bold' } },
                        { content: Number(this.selectedPersonTotal || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), styles: { fontStyle: 'bold', halign: 'right' } },
                        { content: '', colSpan: 2 }
                    ]],
                    showFoot: 'lastPage',
                    styles: { font: 'helvetica', fontSize: 8, cellPadding: 2.5, overflow: 'linebreak' },
                    headStyles: { fillColor: [49, 46, 129], textColor: 255, fontStyle: 'bold' },
                    footStyles: { fillColor: [238, 242, 255], textColor: [31, 41, 55] },
                    margin: { left: 14, right: 14 }
                });

                const pageCount = doc.internal.getNumberOfPages();
                for (let page = 1; page <= pageCount; page++) {
                    doc.setPage(page);
                    doc.setFont('helvetica', 'normal');
                    doc.setFontSize(8);
                    doc.text('Trusted Friends Ventures Limited | Borrower Installment Statement', 14, doc.internal.pageSize.getHeight() - 8);
                    doc.text('Page ' + page + ' of ' + pageCount, pageWidth - 14, doc.internal.pageSize.getHeight() - 8, { align: 'right' });
                }

                const pdfBlob = doc.output('blob');
                this.downloadStatementFile(pdfBlob, this.getPersonStatementFilename('pdf'));
                showToast('Borrower statement PDF download started.');
            } catch (error) {
                console.error('Borrower installment PDF export failed:', error);
                showToast('Unable to download PDF: ' + (error && error.message ? error.message : 'Unknown error'), 'error');
            }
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
