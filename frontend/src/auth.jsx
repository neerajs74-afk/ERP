import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { api } from './api'
import { ErrorBox } from './journals'

function Card({ title, children }) {
  return (
    <div className="signin">
      <div className="signin-card">
        <div className="brand-lg">ERP <span>Ledger Core</span></div>
        {title && <h2 className="signin-title">{title}</h2>}
        {children}
      </div>
    </div>
  )
}

/** Step 1: email and password (company code only when the email exists in several companies). */
export function Login({ onNext }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [tenantCode, setTenantCode] = useState('')
  const [askTenant, setAskTenant] = useState(false)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError(null)
    try {
      const r = await api('/auth/login', { method: 'POST', body: { email, password, tenantCode: tenantCode || undefined } })
      setPassword(''); onNext(r.next)
    } catch (err) {
      if (err.needTenant) setAskTenant(true)
      setError(err)
    } finally { setBusy(false) }
  }
  return (
    <Card title="Sign in">
      <form onSubmit={submit} className="stack">
        <label className="field"><span>Work email</span>
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></label>
        <label className="field"><span>Password</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        {askTenant && (
          <label className="field"><span>Company code</span>
            <input value={tenantCode} onChange={(e) => setTenantCode(e.target.value.toUpperCase())} maxLength={12} required /></label>
        )}
        <ErrorBox error={error} />
        <button className="btn primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="muted small">Forgotten your password? Ask your Super Admin for a reset link.</p>
      </form>
    </Card>
  )
}

/** Step 2a: first-time authenticator setup. */
export function EnrollMfa({ onDone, onCancel }) {
  const [data, setData] = useState(null)
  const [qr, setQr] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    api('/auth/mfa/enroll', { method: 'POST' })
      .then(async (d) => { setData(d); setQr(await QRCode.toDataURL(d.otpauthUri, { margin: 1, width: 200 })) })
      .catch(setError)
  }, [])
  return (
    <Card title="Set up your authenticator app">
      <p className="muted">Your role needs a second sign-in step. Scan this code with Google Authenticator, Microsoft Authenticator or a similar app, then enter the 6-digit code it shows.</p>
      <ErrorBox error={error} />
      {data && (
        <div className="enroll">
          {qr && <img src={qr} alt="QR code for your authenticator app" width={200} height={200} />}
          <div className="muted small">Can't scan? Enter this key in the app:</div>
          <code className="secret">{data.secret.match(/.{1,4}/g).join(' ')}</code>
        </div>
      )}
      <CodeForm onDone={onDone} />
      <button className="btn ghost block" onClick={onCancel}>Cancel and sign out</button>
    </Card>
  )
}

/** Step 2b: the code on each sign-in. */
export function VerifyMfa({ onDone, onCancel }) {
  return (
    <Card title="Enter your code">
      <p className="muted">Open your authenticator app and enter the 6-digit code for ERP.</p>
      <CodeForm onDone={onDone} />
      <button className="btn ghost block" onClick={onCancel}>Cancel and sign out</button>
    </Card>
  )
}

function CodeForm({ onDone }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError(null)
    try { await api('/auth/mfa/verify', { method: 'POST', body: { code } }); onDone() }
    catch (err) { setError(err); setCode('') } finally { setBusy(false) }
  }
  return (
    <form onSubmit={submit} className="stack">
      <label className="field"><span>6-digit code</span>
        <input className="otp" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6}
               value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus /></label>
      <ErrorBox error={error} />
      <button className="btn primary block" disabled={busy || code.length !== 6}>Verify</button>
    </form>
  )
}

/** Set a password from a one-time link: #/setup?token=… */
export function SetPassword({ token }) {
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [done, setDone] = useState(null)
  const [error, setError] = useState(null)
  const submit = async (e) => {
    e.preventDefault(); setError(null)
    if (pw !== pw2) { setError({ message: 'The two passwords do not match' }); return }
    try { setDone(await api('/auth/setup', { method: 'POST', body: { token, password: pw } })) } catch (err) { setError(err) }
  }
  if (done) {
    return (
      <Card title="Password set">
        <p>You can now sign in as <b>{done.email}</b>.</p>
        <a className="btn primary block" href="#/journals">Go to sign in</a>
      </Card>
    )
  }
  return (
    <Card title="Choose your password">
      <form onSubmit={submit} className="stack">
        <p className="muted small">At least 12 characters. A few unrelated words make a strong, memorable password.</p>
        <label className="field"><span>New password</span>
          <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} minLength={12} required autoFocus /></label>
        <label className="field"><span>Repeat it</span>
          <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required /></label>
        <ErrorBox error={error} />
        <button className="btn primary block">Set password</button>
      </form>
    </Card>
  )
}

/** Super Admin: users, their roles and second-factor status; issue setup links. */
export function Users({ ctx }) {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const [link, setLink] = useState(null)
  useEffect(() => { api('/admin/users').then(setRows).catch(setError) }, [])
  const issue = async (u, purpose) => {
    setError(null); setLink(null)
    try {
      const r = await api(`/admin/users/${u.user_id}/setup-link`, { method: 'POST', body: { purpose } })
      setLink(r.sent
        ? { user: u, sent: true, to: r.to, hours: r.expiresInHours, purpose }
        : { user: u, url: `${window.location.origin}${window.location.pathname}#/setup?token=${r.token}`, hours: r.expiresInHours, purpose })
    } catch (e) { setError(e) }
  }
  return (
    <section>
      <div className="page-head"><h1>Users <small>{ctx.me.tenant_code} · SU01</small></h1></div>
      <ErrorBox error={error} />
      {link?.sent && (
        <div className="alert ok">
          {link.purpose === 'reset' ? 'Reset' : 'Invite'} link emailed to <b>{link.to}</b>. It works once and expires in {link.hours} hours.
        </div>
      )}
      {link && !link.sent && (
        <div className="alert ok">
          One-time link for <b>{link.user.display_name}</b>, valid {link.hours} hours. Send it to them privately; it works once.
          <div className="copy-row">
            <input readOnly value={link.url} onFocus={(e) => e.target.select()} aria-label="Setup link" />
            <button className="btn" onClick={() => navigator.clipboard?.writeText(link.url)}>Copy</button>
          </div>
        </div>
      )}
      {!rows ? <p className="muted">Loading…</p> : (
        <table className="grid">
          <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Second factor</th><th>Last sign-in</th><th></th></tr></thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.user_id}>
                <td>{u.display_name}</td><td>{u.email}</td>
                <td className="small">{u.roles.map((r) => `${r.le} ${r.role.replaceAll('_', ' ')}`).join(', ')}</td>
                <td>{u.mfa_enrolled_at ? <span className="badge s-posted">Enrolled</span> : u.needs_mfa ? <span className="badge s-warn">Required, not set up</span> : <span className="muted">Not required</span>}</td>
                <td className="nowrap">{u.last_login_at ? new Date(u.last_login_at).toLocaleString('en-IN') : '—'}</td>
                <td className="nowrap">
                  <button className="btn" onClick={() => issue(u, 'invite')}>Invite link</button>{' '}
                  <button className="btn ghost" onClick={() => issue(u, 'reset')}>Reset link</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
