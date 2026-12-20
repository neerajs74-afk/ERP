import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, loadSession, saveSession, setAuthMode } from './api'
import { EnrollMfa, Login, SetPassword, Users, VerifyMfa } from './auth'
import { Inbox, JournalEntry, JournalList, JournalView } from './journals'
import { BpLedger, Periods, TrialBalance } from './reports'
import { GstSeries, MaterialGroups, Migration } from './setup'
import { OrgMasters } from './orgmasters'
import { MaterialTypes, Materials } from './materials'
import { screenInfo } from './screenInfo'
import './styles.css'

// role codes to the names people use (the database holds the same names on role)
const ROLE_NAMES = { erp_controller: 'ERP Controller', mdm_manager: 'ERP MDM Manager', finance_controller: 'Finance Controller',
  finance_manager: 'Finance Manager', super_admin: 'Super Admin', accountant_direct: 'Accountant (posts directly)' }
const roleLabel = (codes) => (codes || '').split(/,\s*/).filter(Boolean).map((c) => ROLE_NAMES[c] || c.replaceAll('_', ' ')).join(', ')

// SAP continuity (BRD §2.8.2): T-codes typed in global search open the matching screen.
export const TCODES = {
  FB50: { to: '#/journal/new', label: 'Enter G/L journal' },
  F02: { to: '#/journal/new', label: 'Enter G/L journal' },
  FB03: { to: '#/journals', label: 'Display documents' },
  FBV0: { to: '#/inbox', label: 'Approve parked documents' },
  FB08: { to: '#/journals?status=posted', label: 'Reverse document' },
  'F.01': { to: '#/tb', label: 'Trial balance' },
  S_ALR_87012277: { to: '#/tb', label: 'Trial balance' },
  FBL1N: { to: '#/bp?role=vendor', label: 'Vendor line items' },
  FBL5N: { to: '#/bp?role=customer', label: 'Customer line items' },
  OB52: { to: '#/periods', label: 'Open and close posting periods' },
  SU01: { to: '#/users', label: 'Users and setup links' },
  LTMC: { to: '#/migration', label: 'Opening balances (migration cockpit)' },
  FBN1: { to: '#/series', label: 'GST document series' },
  OX18: { to: '#/org', label: 'Organisation structure' },
  OMSF: { to: '#/material-groups', label: 'Material groups' },
  MM01: { to: '#/materials', label: 'Create material' },
  MM03: { to: '#/materials', label: 'Display material' },
  OMS2: { to: '#/material-types', label: 'Material types' },
}

const NAV = [
  { to: '#/journal/new', label: 'New journal', tcode: 'FB50' },
  { to: '#/journals', label: 'Journals', tcode: 'FB03' },
  { to: '#/inbox', label: 'Approval inbox', tcode: 'FBV0' },
  { to: '#/tb', label: 'Trial balance', tcode: 'F.01' },
  { to: '#/bp', label: 'Partner ledger', tcode: 'FBL1N' },
  { to: '#/periods', label: 'Posting periods', tcode: 'OB52' },
]

function useHash() {
  const [hash, setHash] = useState(() => window.location.hash || '#/journals')
  useEffect(() => {
    const on = () => setHash(window.location.hash || '#/journals')
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const [path, qs] = hash.slice(1).split('?')
  return { path, query: new URLSearchParams(qs || '') }
}

const SYNTHETIC_TENANT = 'a0000000-0000-0000-0000-000000000001'

function SignIn({ onSignIn }) {
  const [tenantId, setTenantId] = useState(SYNTHETIC_TENANT)
  const [users, setUsers] = useState([])
  const [error, setError] = useState(null)
  useEffect(() => {
    api(`/dev/users?tenant=${tenantId}`, { session: {} }).then(setUsers).catch((e) => setError(e.message))
  }, [tenantId])
  return (
    <div className="signin">
      <div className="signin-card">
        <div className="brand-lg">ERP <span>Ledger Core</span></div>
        <p className="muted">Development sign-in. Only the synthetic test group can be used until production sign-in (ERP-12) is in place.</p>
        <label className="field">
          <span>Tenant ID</span>
          <input value={tenantId} onChange={(e) => setTenantId(e.target.value.trim())} />
        </label>
        {error && <div className="alert error">{error}</div>}
        <div className="user-list">
          {users.map((u) => (
            <button key={u.user_id} className="user-pick" onClick={() => onSignIn({ tenantId, userId: u.user_id })}>
              <strong>{u.display_name}</strong>
              <span>{roleLabel(u.roles)}</span>
            </button>
          ))}
          {!users.length && !error && <p className="muted">No users found for this tenant.</p>}
        </div>
      </div>
    </div>
  )
}

// Dev sign-in only: switch the signed-in test user without signing out, staying on the same screen.
// Production builds (npm run build:prod) leave the developer user switcher out entirely.
const DEV_TOOLS = import.meta.env.VITE_DEV_TOOLS !== 'off'

function DevUserSwitch({ session, onSwitch }) {
  const [users, setUsers] = useState([])
  useEffect(() => {
    api(`/dev/users?tenant=${session.tenantId}`, { session: {} }).then(setUsers).catch(() => setUsers([]))
  }, [session.tenantId])
  if (!users.length) return null
  return (
    <label className="dev-switch" title="Dev sign-in: switch test user to review the same screen with another role">
      <span>Signed in as</span>
      <select value={session.userId} onChange={(e) => onSwitch(e.target.value)} aria-label="Switch test user">
        {users.map((u) => <option key={u.user_id} value={u.user_id}>{u.display_name} · {roleLabel(u.roles)}</option>)}
      </select>
    </label>
  )
}

function TcodeSearch() {
  const [q, setQ] = useState('')
  const [msg, setMsg] = useState(null)
  const go = (e) => {
    e.preventDefault()
    const code = q.trim().toUpperCase().replace(/^\/N/, '')
    const hit = TCODES[code]
    if (hit) { window.location.hash = hit.to.slice(1); setQ(''); setMsg(null) }
    else setMsg(code ? `${code} is not mapped yet` : null)
  }
  return (
    <form className="tcode" onSubmit={go} title="Type an SAP transaction code, e.g. FB50, F.01, FBL1N">
      <input placeholder="T-code (FB50, F.01, FBL1N…)" value={q} onChange={(e) => { setQ(e.target.value); setMsg(null) }}
             list="tcodes" aria-label="Transaction code" />
      <datalist id="tcodes">
        {Object.entries(TCODES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
      </datalist>
      {msg && <span className="tcode-msg">{msg}</span>}
    </form>
  )
}

export default function App() {
  const [mode, setMode] = useState(null)            // 'session' | 'dev'
  const [stage, setStage] = useState('checking')    // checking | login | enroll | mfa | ready
  const [session, setSession] = useState(loadSession)
  const [me, setMe] = useState(null)
  const [le, setLe] = useState(() => loadSession()?.le || null)
  const [error, setError] = useState(null)
  const { path, query } = useHash()

  useEffect(() => {
    api('/auth/mode').then((m) => { setAuthMode(m.mode); setMode(m.mode) }).catch((e) => setError(e.message))
  }, [])

  const loadMe = () => api('/me').then((m) => {
    setMe(m); setStage('ready')
    const codes = m.roles.map((r) => r.le_code)
    setLe((cur) => (cur && codes.includes(cur) ? cur : codes[0] || null))
  }).catch((e) => {
    if (e.status === 401) { setMe(null); setStage(e.next === 'enroll' ? 'enroll' : e.next === 'mfa' ? 'mfa' : 'login') }
    else setError(e.message)
  })

  useEffect(() => {
    if (!mode) return
    if (mode === 'dev' && !session) { setStage('login'); return }
    loadMe()
  }, [mode, session]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (le) saveSession({ ...(loadSession() || {}), le }) }, [le])

  const devSignIn = (s) => { saveSession(s); setSession(s); window.location.hash = '/journals' }
  const switchUser = (userId) => { const s = { ...(loadSession() || session), userId }; saveSession(s); setSession(s) }
  const signOut = async () => {
    if (mode === 'session') await api('/auth/logout', { method: 'POST' }).catch(() => undefined)
    saveSession(null); setSession(null); setMe(null); setStage('login')
  }
  const afterLogin = (next) => { if (next === 'done') loadMe(); else setStage(next) }

  const rolesHere = useMemo(() => me?.roles.find((r) => r.le_code === le)?.roles || [], [me, le])
  const permsHere = useMemo(() => me?.roles.find((r) => r.le_code === le)?.permissions || [], [me, le])
  const can = useCallback((...ps) => ps.some((p) => permsHere.includes(p)), [permsHere])
  const isUserManager = !!me?.roles.some((r) => r.permissions.includes('user.manage'))

  if (path === '/setup') return <SetPassword token={query.get('token') || ''} />
  if (!mode || stage === 'checking') return <div className="loading">{error || 'Loading…'}</div>
  if (stage === 'login') return mode === 'dev' ? <SignIn onSignIn={devSignIn} /> : <Login onNext={afterLogin} />
  if (stage === 'enroll') return <EnrollMfa onDone={loadMe} onCancel={signOut} />
  if (stage === 'mfa') return <VerifyMfa onDone={loadMe} onCancel={signOut} />
  if (!me) return <div className="loading">{error || 'Loading…'}</div>

  const leInfo = me.roles.find((r) => r.le_code === le)
  const ctx = {
    me, le, can, reloadMe: loadMe, groupCurrency: me.group_currency, showGroup: me.group_currency !== 'INR',
    threshold: Number(leInfo?.jv_threshold_inr ?? 0), approvalMode: leInfo?.approval_mode, migrationLocked: !!leInfo?.migration_locked,
  }
  let page
  if (path === '/journal/new') page = <JournalEntry ctx={ctx} query={query} />
  else if (/^\/journal\/[^/]+\/edit$/.test(path)) page = <JournalEntry ctx={ctx} query={query} editId={path.split('/')[2]} />
  else if (path.startsWith('/journal/')) page = <JournalView ctx={ctx} id={path.split('/')[2]} />
  else if (path === '/inbox') page = <Inbox ctx={ctx} />
  else if (path === '/tb') page = <TrialBalance ctx={ctx} />
  else if (path === '/bp') page = <BpLedger ctx={ctx} role={query.get('role')} />
  else if (path === '/periods') page = <Periods ctx={ctx} />
  else if (path === '/users') page = <Users ctx={ctx} />
  else if (path === '/migration') page = <Migration ctx={ctx} />
  else if (path === '/series') page = <GstSeries ctx={ctx} />
  else if (path === '/org') page = <OrgMasters ctx={ctx} />
  else if (path === '/material-groups') page = <MaterialGroups ctx={ctx} />
  else if (path === '/materials') page = <Materials ctx={ctx} code={query.get('code')} />
  else if (path === '/material-types') page = <MaterialTypes ctx={ctx} />
  else page = <JournalList ctx={ctx} status={query.get('status')} />

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">ERP <span>Ledger Core</span></div>
        <nav>
          {[...NAV,
            ...(ctx.can('migration.manage', 'report.view') ? [{ to: '#/migration', label: 'Opening balances', tcode: 'LTMC' }] : []),
            ...(ctx.can('master.manage', 'report.view') ? [{ to: '#/org', label: 'Org structure', tcode: 'OX18' }, { to: '#/material-groups', label: 'Material groups', tcode: 'OMSF' }, { to: '#/materials', label: 'Materials', tcode: 'MM03' }, { to: '#/material-types', label: 'Material types', tcode: 'OMS2' }] : []),
            ...(ctx.can('master.manage') ? [{ to: '#/series', label: 'GST series', tcode: 'FBN1' }] : []),
            ...(isUserManager ? [{ to: '#/users', label: 'Users', tcode: 'SU01' }] : [])].map((n) => (
            <a key={n.to} href={n.to} className={'#' + path === n.to ? 'active' : ''}>
              <span>{n.label}</span><kbd>{n.tcode}</kbd>
            </a>
          ))}
        </nav>
        <div className="side-foot">
          <div className="muted small">{me.tenant_name}</div>
          <div className="muted small">Group currency {me.group_currency}</div>
          {mode === 'dev' && <div className="dev-flag">Dev sign-in</div>}
        </div>
      </aside>
      <div className="main">
        <header className="top">
          <TcodeSearch />
          <div className="top-right">
            <label className="le-pick">
              <span>Legal entity</span>
              <select value={le || ''} onChange={(e) => setLe(e.target.value)}>
                {me.roles.map((r) => <option key={r.le_code} value={r.le_code}>{r.le_code} · {r.le_name}</option>)}
              </select>
            </label>
            {DEV_TOOLS && mode === 'dev' && session && <DevUserSwitch session={session} onSwitch={switchUser} />}
            <div className="who">
              <strong>{me.display_name}</strong>
              <span>{rolesHere.map((r) => roleLabel(r)).join(', ') || 'no role in this LE'}</span>
            </div>
            <button className="btn ghost" onClick={signOut}>Sign out</button>
          </div>
        </header>
        <main className="content" key={`${le}|${me.user_id}`}>
          <p className="screen-desc" role="note">{screenInfo(path, query)}</p>
          {page}
        </main>
      </div>
    </div>
  )
}
