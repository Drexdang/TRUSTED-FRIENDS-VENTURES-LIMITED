function login(email, password) {
    return auth.signInWithEmailAndPassword(email, password)
        .then(() => showToast('Logged in successfully'))
        .catch(err => showToast(err.message, 'error'));
}

function sendPasswordReset(email) {
    const normalizedEmail = String(email || '').trim();
    if (!normalizedEmail) {
        showToast('Enter your account email address first.', 'error');
        return Promise.resolve(false);
    }
    return auth.sendPasswordResetEmail(normalizedEmail)
        .then(() => {
            showToast('If the account exists, a password-reset email has been sent. Check your inbox and spam folder.');
            return true;
        })
        .catch(err => {
            console.error('Password reset request failed:', err);
            const messages = {
                'auth/invalid-email': 'Enter a valid email address.',
                'auth/too-many-requests': 'Too many requests. Please wait and try again.',
                'auth/network-request-failed': 'Network error. Check your connection and try again.'
            };
            showToast(messages[err.code] || 'Unable to send the reset email. Please try again later.', 'error');
            return false;
        });
}

function logout() {
    return auth.signOut().then(() => showToast('Logged out'));
}

async function isAdmin(user) {
    if (!user) return false;
    try {
        const token = await user.getIdTokenResult();
        if (token.claims && token.claims.admin) return true;
        const doc = await db.collection('users').doc(user.uid).get();
        return doc.exists && doc.data().role === 'admin';
    } catch (error) {
        console.error('Error checking admin status:', error);
        return false;
    }
}

auth.onAuthStateChanged(async user => {
    const adminStatus = user ? await isAdmin(user) : false;
    window.dispatchEvent(new CustomEvent('auth-changed', {
        detail: { user, isAdmin: adminStatus }
    }));
});

window.login = login;
window.sendPasswordReset = sendPasswordReset;
window.logout = logout;
window.isAdmin = isAdmin;