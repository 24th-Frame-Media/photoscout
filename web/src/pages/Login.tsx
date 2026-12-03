import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, Provider } from '../api.js';

const LABEL: Record<Provider, string> = { google: 'Google', discord: 'Discord' };

type AuthTab = 'password' | 'register' | 'email';

export default function Login({
  providers,
  localAuth = true,
  emailAuth = true,
  onSignedIn,
}: {
  providers: Provider[];
  localAuth?: boolean;
  emailAuth?: boolean;
  onSignedIn?: () => Promise<void> | void;
}) {
  const navigate = useNavigate();
  const initialError = new URLSearchParams(window.location.search).get('error') ?? '';
  const defaultTab: AuthTab = localAuth ? 'password' : 'email';
  const [tab, setTab] = useState<AuthTab>(defaultTab);
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);

  // Local password login/register state
  const [identifier, setIdentifier] = useState('');
  const [username, setUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [password, setPassword] = useState('');

  // Passwordless email OTP / magic link state
  const [email, setEmail] = useState('');
  const [emailSent, setEmailSent] = useState(false);
  const [code, setCode] = useState('');
  const [devPreview, setDevPreview] = useState<{ code?: string; link?: string } | null>(null);

  async function finish(redirect: string) {
    if (onSignedIn) await onSignedIn();
    if (redirect.startsWith('/oauth/')) {
      window.location.assign(redirect);
    } else {
      navigate(redirect || '/', { replace: true });
    }
  }

  async function submitLogin(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await api.login({ identifier: identifier.trim(), password });
      await finish(res.redirect);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitRegister(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await api.register({
        username: username.trim(),
        password,
        ...(regEmail.trim() ? { email: regEmail.trim() } : {}),
      });
      await finish(res.redirect);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitEmailStart(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    setDevPreview(null);
    try {
      const res = await api.emailAuthStart(email.trim());
      setEmailSent(true);
      if (res.devCode || res.devLink) {
        setDevPreview({ code: res.devCode, link: res.devLink });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitEmailVerify(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await api.emailAuthVerify({ email: email.trim(), code: code.trim() });
      await finish(res.redirect);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const anyLocalOrEmail = localAuth || emailAuth;

  return (
    <div className="signin signin--page">
      <h2>Sign in</h2>
      {error && <p className="status-line error">{error}</p>}

      {anyLocalOrEmail && (
        <div className="signin__tabs" role="tablist">
          {localAuth && (
            <>
              <button type="button" role="tab" aria-selected={tab === 'password'} className={tab === 'password' ? 'active' : ''}
                onClick={() => { setTab('password'); setError(''); }}>
                Password
              </button>
              <button type="button" role="tab" aria-selected={tab === 'register'} className={tab === 'register' ? 'active' : ''}
                onClick={() => { setTab('register'); setError(''); }}>
                Create account
              </button>
            </>
          )}
          {emailAuth && (
            <button type="button" role="tab" aria-selected={tab === 'email'} className={tab === 'email' ? 'active' : ''}
              onClick={() => { setTab('email'); setError(''); }}>
              Email code
            </button>
          )}
        </div>
      )}

      {localAuth && tab === 'password' && (
        <form className="signin__form" onSubmit={(e) => void submitLogin(e)}>
          <label>
            Username or email
            <input
              type="text"
              autoComplete="username"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="handle or you@example.com"
              required
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      )}

      {localAuth && tab === 'register' && (
        <form className="signin__form" onSubmit={(e) => void submitRegister(e)}>
          <label>
            Handle
            <input
              type="text"
              autoComplete="username"
              minLength={3}
              maxLength={24}
              pattern="[A-Za-z0-9_]+"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="letters, digits, underscores"
              required
            />
          </label>
          <label>
            Email <span className="hint">(optional)</span>
            <input
              type="email"
              autoComplete="email"
              value={regEmail}
              onChange={(e) => setRegEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </label>
          <label>
            Password <span className="hint">(min 8 characters)</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Creating account…' : 'Create account'}
          </button>
        </form>
      )}

      {emailAuth && tab === 'email' && (
        <div className="signin__form">
          {!emailSent ? (
            <form className="signin__form" onSubmit={(e) => void submitEmailStart(e)}>
              <label>
                Email address
                <input
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                />
              </label>
              <button type="submit" className="primary" disabled={busy}>
                {busy ? 'Sending code…' : 'Send sign-in code & link'}
              </button>
            </form>
          ) : (
            <form className="signin__form" onSubmit={(e) => void submitEmailVerify(e)}>
              <p className="hint m-0">
                We sent a 6-digit code and magic link to <strong>{email}</strong>.
              </p>
              {devPreview?.code && (
                <div className="signinsetup">
                  <p className="hint m-0">Local dev mode (no mail provider configured):</p>
                  <p className="m-0">
                    Code: <code>{devPreview.code}</code>
                    {devPreview.link && <> · <a href={devPreview.link}>Click magic link</a></>}
                  </p>
                </div>
              )}
              <label>
                6-digit code
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="\d{6}"
                  maxLength={6}
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="123456"
                  required
                />
              </label>
              <div className="spots-card__actions">
                <button type="submit" className="primary" disabled={busy}>
                  {busy ? 'Verifying…' : 'Verify & sign in'}
                </button>
                <button type="button" onClick={() => { setEmailSent(false); setCode(''); setDevPreview(null); }}>
                  Use another email
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {providers.length > 0 && (
        <>
          {anyLocalOrEmail && <div className="signin__divider"><span>or</span></div>}
          <div className="signin__providers">
            {providers.map((p) => (
              <a key={p} className="button" href={`/api/auth/${p}/start`}>Continue with {LABEL[p]}</a>
            ))}
          </div>
        </>
      )}

      {!anyLocalOrEmail && providers.length === 0 && (
        <p className="hint">Sign-in is not configured on this instance.</p>
      )}

      <p className="hint mt-12">
        By signing in you agree to the <a href="/terms">terms</a>. See how we handle your data in the <a href="/privacy">privacy policy</a>.
      </p>
    </div>
  );
}
