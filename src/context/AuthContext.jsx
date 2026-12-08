import { useEffect, useState } from 'react';
import App from '../App.jsx';
import AuthForm from '../components/AuthModal.jsx';
import { getAccount, authenticate, signOut, SESSION_EXPIRED } from '../api.js';

export default function AccountGate() {
  const [emailLink, setEmailLink] = useState(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const mode = params.get('account-action');
    const token = params.get('token');
    return (mode === 'verify-email' || mode === 'reset-password') && token ? { mode, token } : null;
  });
  const [account, setAccount] = useState(undefined);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let active = true;
    getAccount().then((data) => {
      if (active) setAccount(data);
    }).catch((err) => {
      if (active) setError(err.message);
    });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    const expire = () => setAccount(null);
    window.addEventListener(SESSION_EXPIRED, expire);
    return () => window.removeEventListener(SESSION_EXPIRED, expire);
  }, []);

  async function logout() {
    setSigningOut(true);
    setError('');
    try {
      await signOut();
      setAccount(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setSigningOut(false);
    }
  }

  if (account === undefined) {
    return (
      <main className="auth-page">
        <section className="auth-card">
          <h1>StudySync</h1>
          {error ? (
            <>
              <p role="alert">{error}</p>
              <button onClick={() => { setError(''); setAttempt(attempt + 1); }}>Retry</button>
            </>
          ) : <p role="status">Checking your session...</p>}
        </section>
      </main>
    );
  }

  if (!account || emailLink) {
    return <AuthForm emailLink={emailLink} onLeaveEmailLink={() => {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      if (account) {
        setAccount(undefined);
        setAttempt(attempt + 1);
      }
      setEmailLink(null);
    }} onAuthenticate={async (mode, credentials) => {
      const result = await authenticate(mode, credentials);
      if (mode === 'login') setAccount(result);
      return result;
    }} />;
  }

  return <App key={account.id} account={account} onSignOut={logout}
    signingOut={signingOut} accountError={error} />;
}
