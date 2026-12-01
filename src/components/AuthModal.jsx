import { useState } from 'react';

const PASSWORD_HINT = 'Use at least 9 characters, including a digit and a special character.';
const TITLES = {
  login: 'Sign in',
  register: 'Create an account',
  'forgot-password': 'Recover your account',
  'resend-verification': 'Resend verification email',
  'verify-email': 'Verify your email',
  'reset-password': 'Reset your password',
};

export default function AuthForm({ onAuthenticate, emailLink, onLeaveEmailLink }) {
  const [mode, setMode] = useState(emailLink?.mode ?? 'login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const registering = mode === 'register';
  const submittingLink = mode === 'verify-email' || mode === 'reset-password';
  const newPassword = registering || mode === 'reset-password';
  const hasPassword = mode === 'login' || registering || submittingLink;

  function changeMode(nextMode) {
    if (emailLink) onLeaveEmailLink();
    setMode(nextMode);
    setError('');
    setMessage('');
  }

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const credentials = Object.fromEntries(new FormData(form));
    if (newPassword && (
      [...credentials.password].length < 9
      || !/[0-9]/.test(credentials.password)
      || !/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(credentials.password)
    )) {
      setError(PASSWORD_HINT);
      return;
    }
    if (submittingLink) credentials.token = emailLink.token;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await onAuthenticate(mode, credentials);
      if (mode === 'register') {
        setMessage(result.message);
      } else if (mode === 'forgot-password' || mode === 'resend-verification') {
        setMessage('If this address is eligible, you’ll receive an email with a link.');
      } else if (submittingLink) {
        onLeaveEmailLink();
        setMode('login');
        setMessage(mode === 'verify-email' ? 'Email verified. You can now sign in.'
          : 'Password updated. Sign in with your new password.');
      }
    } catch (err) {
      setError(err.message);
    } finally {
      if (hasPassword) form.elements.password.value = '';
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-title">
        <h1>StudySync</h1>
        <h2 id="auth-title">{TITLES[mode]}</h2>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        <form key={mode} onSubmit={submit}>
          {registering && (
            <label>Username<input name="name" autoComplete="username" required maxLength={100} /></label>
          )}
          {!submittingLink && (
            <label>
              Email
              <input type="email" name="email" autoComplete={mode === 'login' ? 'username' : 'email'}
                required maxLength={254} />
            </label>
          )}
          {hasPassword && (
            <label>
              {mode === 'reset-password' ? 'New password' : 'Password'}
              <input type="password" name="password" required maxLength={128}
                minLength={newPassword ? 9 : undefined}
                autoComplete={newPassword ? 'new-password' : 'current-password'}
                aria-describedby={newPassword ? 'password-hint' : undefined} />
            </label>
          )}
          {newPassword && <small id="password-hint">{PASSWORD_HINT}</small>}
          <button type="submit" disabled={busy}>
            {registering ? 'Create account' : (mode === 'login' || submittingLink ? TITLES[mode] : 'Send email')}
          </button>
        </form>
        {mode === 'login' ? (
          <>
            <button type="button" disabled={busy} onClick={() => changeMode('register')}>
              Create a StudySync account
            </button>
            <button type="button" disabled={busy} onClick={() => changeMode('forgot-password')}>
              Forgot password?
            </button>
          </>
        ) : (
          <>
            {registering && (
              <button type="button" disabled={busy} onClick={() => changeMode('resend-verification')}>
                Resend verification email
              </button>
            )}
            {mode === 'resend-verification' ? (
              <button type="button" disabled={busy} onClick={() => changeMode('register')}>Back to account creation</button>
            ) : (
              <button type="button" disabled={busy} onClick={() => changeMode('login')}>Back to sign in</button>
            )}
          </>
        )}
      </section>
    </main>
  );
}
