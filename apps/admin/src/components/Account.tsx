// Pages opened from emailed links: an employee accepting an invite (sets a password), and a password reset.
// Both carry their token in the URL fragment, which never reaches the server's logs.
import { useState, type FormEvent } from 'react';
import { api, type Me } from '../lib/api';

const token = () => new URLSearchParams(location.hash.slice(1)).get('token') ?? '';

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="login">
      <div className="login-card">
        <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width="48" height="48" />
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

function PasswordForm({ cta, busy, error, onSubmit, existing }: { cta: string; busy: boolean; error: string; onSubmit: (pw: string) => void; existing?: boolean }) {
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const mismatch = !existing && again !== '' && pw !== again;
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (!mismatch) onSubmit(pw); }}>
      <label className="field-label">{existing ? 'Your password' : 'New password'}
        <input className="input" type="password" autoComplete={existing ? 'current-password' : 'new-password'} minLength={10} required autoFocus value={pw} onChange={e => setPw(e.target.value)} />
      </label>
      {!existing && (
        <label className="field-label">Type it again
          <input className="input" type="password" autoComplete="new-password" minLength={10} required value={again} onChange={e => setAgain(e.target.value)} />
        </label>
      )}
      <p className="hint">At least 10 characters. A short sentence is easy to remember and hard to guess.</p>
      {(error || mismatch) && <p className="error" role="alert">{mismatch ? 'The two passwords don’t match.' : error}</p>}
      <button className="btn primary wide" disabled={busy || mismatch}>{busy ? 'Saving…' : cta}</button>
    </form>
  );
}

export function AcceptInvite({ onDone }: { onDone: (me: Me) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [existing, setExisting] = useState(false);
  async function accept(password: string) {
    setBusy(true);
    setError('');
    try { onDone(await api<Me>('/staff/invites/accept', { body: { token: token(), password } })); } catch (x) {
      const e = x as Error & { code?: string };
      if (e.code === 'INVALID_CREDENTIALS') setExisting(true); // they already have an account: ask for its password
      setError(e.message);
      setBusy(false);
    }
  }
  return (
    <Shell title="Join the team">
      <p className="muted">{existing ? 'This email already has an account. Enter its password to join this shop too.' : 'Set a password to finish creating your staff account.'}</p>
      <PasswordForm cta="Join" busy={busy} error={error} onSubmit={accept} existing={existing} />
    </Shell>
  );
}

export function ResetPassword() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  async function reset(password: string) {
    setBusy(true);
    setError('');
    try { await api('/auth/password/reset', { body: { token: token(), password } }); setDone(true); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <Shell title="Choose a new password">
      {done ? (
        <>
          <p className="muted">Your password is changed and you’ve been signed out everywhere else.</p>
          <a className="btn primary wide" href="/">Sign in</a>
        </>
      ) : <PasswordForm cta="Save password" busy={busy} error={error} onSubmit={reset} />}
    </Shell>
  );
}

/** byEmail false: this shop can't send email yet, so say so rather than promise a link that won't come. */
export function ForgotPassword({ onBack, byEmail = true }: { onBack: () => void; byEmail?: boolean }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!byEmail) return (
    <>
      <p className="muted">Password reset by email isn’t switched on for this shop yet, so no reset email would arrive. Ask the shop owner to help you back in.</p>
      <button className="btn wide" onClick={onBack}>Back to sign in</button>
    </>
  );
  return sent ? (
    <>
      <p className="muted">If {email} has an account, a reset link is on its way. It works for 15 minutes.</p>
      {import.meta.env.DEV && <p className="hint">Local testing: the email is printed in the API terminal.</p>}
      <button className="btn wide" onClick={onBack}>Back to sign in</button>
    </>
  ) : (
    <form onSubmit={async e => { e.preventDefault(); setBusy(true); await api('/auth/password/forgot', { body: { email } }).catch(() => {}); setBusy(false); setSent(true); }}>
      <label className="field-label">Email<input className="input" type="email" required autoFocus value={email} onChange={e => setEmail(e.target.value)} /></label>
      <button className="btn primary wide" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
      <button type="button" className="link" onClick={onBack}>Back to sign in</button>
    </form>
  );
}
