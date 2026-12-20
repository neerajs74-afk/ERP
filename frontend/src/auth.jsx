import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { api } from './api'
import { ErrorBox } from './journals'
import { Grid } from './grid'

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

/** User managers: users, roles per LE (with SoD checks), second-factor status, setup links; LE approval flow. */
export function Users({ ctx }) {
  const [rows, setRows] = useState(null)
  const [catalog, setCatalog] = useState(null)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [link, setLink] = useState(null)
  const [editing, setEditing] = useState(null)        // { user, le, roles: Set }
  const load = () => Promise.all([api('/admin/users'), api('/admin/roles')]).then(([u, r]) => { setRows(u); setCatalog(r) }).catch(setError)
  useEffect(() => { load() }, [])

  const issue = async (u, purpose) => {
    setError(null); setLink(null); setNotice(null)
    try {
      const r = await api(`/admin/users/${u.user_id}/setup-link`, { method: 'POST', body: { purpose } })
      setLink(r.sent
        ? { user: u, sent: true, to: r.to, hours: r.expiresInHours, purpose }
        : { user: u, url: `${window.location.origin}${window.location.pathname}#/setup?token=${r.token}`, hours: r.expiresInHours, purpose })
    } catch (e) { setError(e) }
  }
  const startEdit = (u) => setEditing({ user: u, le: ctx.le, roles: new Set(u.roles.filter((r) => r.le === ctx.le).map((r) => r.role)) })
  const toggle = (code) => setEditing((e) => { const n = new Set(e.roles); n.has(code) ? n.delete(code) : n.add(code); return { ...e, roles: n } })
  const saveRoles = async () => {
    setError(null); setNotice(null)
    try {
      const r = await api(`/admin/users/${editing.user.user_id}/roles`, { method: 'PUT', body: { le: editing.le, roles: [...editing.roles] } })
      setNotice(r.warnings.length
        ? { kind: 'warn', text: `Saved, with a segregation-of-duties warning: ${r.warnings.map((w) => w.reason).join('; ')}` }
        : { kind: 'ok', text: `Roles saved for ${editing.user.display_name} in ${editing.le}.` })
      setEditing(null); await load()
    } catch (e) { setError(e) }
  }

  return (
    <section>
      <div className="page-head"><h1>Users <small>{ctx.me.tenant_code} · SU01</small></h1></div>
      {ctx.can('master.manage') && <ApprovalSettings ctx={ctx} />}
      <ErrorBox error={error} />
      {notice && <div className={`alert ${notice.kind === 'ok' ? 'ok' : ''}`}>{notice.text}</div>}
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
      {editing && catalog && (
        <div className="card">
          <div className="ev-head">
            <h3 className="h3">Roles of {editing.user.display_name} in
              <select value={editing.le} onChange={(e) => setEditing({ ...editing, le: e.target.value,
                roles: new Set(editing.user.roles.filter((r) => r.le === e.target.value).map((r) => r.role)) })}>
                {ctx.me.roles.map((r) => <option key={r.le_code} value={r.le_code}>{r.le_code}</option>)}
              </select>
            </h3>
            <span className="muted small">Conflicting combinations are refused; flagged ones are saved with a warning.</span>
          </div>
          <div className="role-grid">
            {catalog.roles.map((r) => (
              <label key={r.code} className={`role-pick ${editing.roles.has(r.code) ? 'on' : ''}`}>
                <input type="checkbox" checked={editing.roles.has(r.code)} onChange={() => toggle(r.code)} />
                <span><b>{r.name}</b><small>{r.permissions.join(', ')}</small></span>
              </label>
            ))}
          </div>
          <div className="actions end">
            <button className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn primary" onClick={saveRoles}>Save roles</button>
          </div>
        </div>
      )}
      {!rows ? <p className="muted">Loading…</p> : (
        <Grid>
          <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Second factor</th><th>Last sign-in</th><th></th></tr></thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.user_id}>
                <td>{u.display_name}</td><td>{u.email}</td>
                <td className="small">{u.roles.map((r) => `${r.le} ${r.role.replaceAll('_', ' ')}`).join(', ') || '—'}</td>
                <td>{u.mfa_enrolled_at ? <span className="badge s-posted">Enrolled</span> : u.needs_mfa ? <span className="badge s-warn">Required, not set up</span> : <span className="muted">Not required</span>}</td>
                <td className="nowrap">{u.last_login_at ? new Date(u.last_login_at).toLocaleString('en-IN') : '—'}</td>
                <td className="nowrap">
                  {u.user_id !== ctx.me.user_id && <button className="btn" onClick={() => startEdit(u)}>Roles</button>}{' '}
                  <button className="btn" onClick={() => issue(u, 'invite')}>Invite link</button>{' '}
                  <button className="btn ghost" onClick={() => issue(u, 'reset')}>Reset link</button>
                </td>
              </tr>
            ))}
          </tbody>
        </Grid>
      )}
    </section>
  )
}

const MODES = {
  direct: 'Direct: holders of "Accountant (posts directly)" post without a second person',
  maker_checker: 'Maker-checker: every manual journal needs a second person',
  tiered: 'Tiered: maker-checker, and a Finance Manager above the limit',
}
function ApprovalSettings({ ctx }) {
  const [mode, setMode] = useState(ctx.approvalMode)
  const [limit, setLimit] = useState(String(ctx.threshold))
  const [msg, setMsg] = useState(null)
  const save = async () => {
    setMsg(null)
    try {
      await api(`/admin/legal-entities/${ctx.le}/approval`, { method: 'PUT', body: { mode, thresholdInr: mode === 'tiered' ? limit : undefined } })
      setMsg({ ok: true, text: 'Approval flow saved.' }); ctx.reloadMe()
    } catch (e) { setMsg({ ok: false, text: `${e.code || ''} ${e.message}` }) }
  }
  return (
    <div className="card approval">
      <h3 className="h3">Approval flow for {ctx.le}</h3>
      <div className="actions">
        <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Approval flow">
          {Object.entries(MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {mode === 'tiered' && (
          <label className="field inline"><span>Limit (INR)</span>
            <input className="num" value={limit} onChange={(e) => setLimit(e.target.value.replace(/[^\d.]/g, ''))} style={{ width: 140 }} /></label>
        )}
        <button className="btn" onClick={save}>Save</button>
        {msg && <span className={msg.ok ? 'ok-text' : 'bad-text'}>{msg.text}</span>}
      </div>
      <p className="muted small">Opening balances and their corrections always need a second person, whatever the flow.</p>
    </div>
  )
}
