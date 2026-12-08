// Phone + one-time code. The code field auto-submits at 6 digits and accepts SMS autofill.
import { motion } from 'motion/react';
import { useState, type FormEvent } from 'react';
import { api, type Customer } from '../lib/api';
import { haptic } from '../lib/motion';
import { me } from '../lib/store';

export function SignIn({ onDone }: { onDone: () => void }) {
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const valid = /^[6-9]\d{9}$/.test(phone);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError('');
    try {
      await api('/auth/otp/request', { body: { phone } });
      setSent(true);
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function verify(c = code) {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ customer: Customer }>('/auth/otp/verify', { body: { phone, code: c, ...(name.trim() ? { name: name.trim() } : {}) } });
      me.set(r.customer);
      haptic(12);
      onDone();
    } catch (x) {
      setError((x as Error).message);
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  if (!sent) {
    return (
      <form onSubmit={send}>
        <p className="step-title">Your phone number</p>
        <p className="muted" style={{ marginTop: 4 }}>We’ll text you a 6-digit code. Your number is how you track and collect your order.</p>
        <label className="field">
          <span className="prefix">+91</span>
          <input
            inputMode="numeric" autoComplete="tel-national" placeholder="98765 43210" aria-label="Mobile number" autoFocus
            value={phone} onChange={e => setPhone(e.target.value.replace(/\D/g, '').slice(-10))}
          />
        </label>
        <label className="field">
          <input autoComplete="name" placeholder="Your name (optional)" aria-label="Your name" value={name} onChange={e => setName(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <motion.button className="btn full" style={{ marginTop: 16 }} disabled={!valid || busy} whileTap={{ scale: 0.98 }}>
          {busy ? 'Sending…' : 'Send code'}
        </motion.button>
      </form>
    );
  }

  return (
    <form onSubmit={e => { e.preventDefault(); verify(); }}>
      <p className="step-title">Enter the code</p>
      <p className="muted" style={{ marginTop: 4 }}>
        Sent to +91 {phone}. <button type="button" className="link" onClick={() => { setSent(false); setCode(''); setError(''); }}>Change</button>
      </p>
      <label className="field">
        <input
          className="code" inputMode="numeric" autoComplete="one-time-code" aria-label="6-digit code" autoFocus maxLength={6}
          value={code}
          onChange={e => {
            const c = e.target.value.replace(/\D/g, '').slice(0, 6);
            setCode(c);
            if (c.length === 6) verify(c);
          }}
        />
      </label>
      {import.meta.env.DEV && <p className="note">Local testing: the code is printed in the API terminal.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <motion.button className="btn full" style={{ marginTop: 16 }} disabled={code.length !== 6 || busy} whileTap={{ scale: 0.98 }}>
        {busy ? 'Checking…' : 'Continue'}
      </motion.button>
      <button type="button" className="link" style={{ marginTop: 16 }} disabled={busy} onClick={() => send()}>Send a new code</button>
    </form>
  );
}
