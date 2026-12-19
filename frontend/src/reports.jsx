import { useEffect, useState } from 'react'
import { api, fmtAmt, fmtInr } from './api'
import { ErrorBox } from './journals'

const fyNow = () => { const d = new Date(); return d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1 }
const fyLabel = (fy) => `${fy}-${String((fy + 1) % 100).padStart(2, '0')}`
const FY_CHOICES = [fyNow() - 1, fyNow(), fyNow() + 1]

/* ------------------------------------------------------------------ trial balance */
export function TrialBalance({ ctx }) {
  const [fy, setFy] = useState(fyNow())
  const [tb, setTb] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => { setTb(null); api(`/reports/trial-balance?le=${ctx.le}&fy=${fy}`).then(setTb).catch(setError) }, [ctx.le, fy])
  const balanced = tb && Number(tb.totals.balance_inr) === 0 && Number(tb.totals.balance_group) === 0
  return (
    <section>
      <div className="page-head">
        <h1>Trial balance <small>{ctx.le} · F.01</small></h1>
        <div className="actions">
          <select value={fy} onChange={(e) => setFy(Number(e.target.value))} aria-label="Fiscal year">
            {FY_CHOICES.map((y) => <option key={y} value={y}>FY {fyLabel(y)}</option>)}
          </select>
        </div>
      </div>
      <ErrorBox error={error} />
      {!tb ? <p className="muted">Loading…</p> : !tb.rows.length ? <p className="empty">No postings in FY {fyLabel(fy)}.</p> : (
        <>
          <div className={`alert ${balanced ? 'ok' : 'error'}`}>
            {balanced ? (ctx.showGroup ? `Balanced in INR and ${ctx.groupCurrency}.` : 'Balanced.') : 'Out of balance. Check the audit trail and report this.'}
          </div>
          <table className="grid">
            <thead><tr>
              <th>Account</th><th>Name</th><th>Type</th>
              <th className="num">Debit (INR)</th><th className="num">Credit (INR)</th>
              <th className="num">Balance (INR)</th>{ctx.showGroup && <th className="num">Balance ({ctx.groupCurrency})</th>}
            </tr></thead>
            <tbody>
              {tb.rows.map((r) => (
                <tr key={r.account_code}>
                  <td className="mono">{r.account_code}</td><td>{r.account_name}</td><td className="muted">{r.acct_type}</td>
                  <td className="num">{fmtInr(r.debit_inr)}</td><td className="num">{fmtInr(r.credit_inr)}</td>
                  <td className={`num ${Number(r.balance_inr) < 0 ? 'cr' : ''}`}>{fmtInr(r.balance_inr)}</td>
                  {ctx.showGroup && <td className="num muted">{fmtAmt(r.balance_group, ctx.groupCurrency)}</td>}
                </tr>
              ))}
            </tbody>
            <tfoot><tr>
              <td colSpan={3}><b>Total</b></td>
              <td className="num"><b>{fmtInr(tb.totals.debit_inr)}</b></td>
              <td className="num"><b>{fmtInr(tb.totals.credit_inr)}</b></td>
              <td className="num"><b>{fmtInr(tb.totals.balance_inr)}</b></td>
              {ctx.showGroup && <td className="num"><b>{fmtAmt(tb.totals.balance_group, ctx.groupCurrency)}</b></td>}
            </tr></tfoot>
          </table>
          <p className="muted small">Debit balances positive, credit balances negative.</p>
        </>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ partner ledger */
export function BpLedger({ ctx, role }) {
  const [partners, setPartners] = useState([])
  const [bp, setBp] = useState('')
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    api(`/lookups?le=${ctx.le}`).then((l) => {
      const ps = l.partners.filter((p) => !role || p.role === role)
      const uniq = [...new Map(ps.map((p) => [p.code, p])).values()]
      setPartners(uniq); setBp(uniq[0]?.code || '')
    }).catch(setError)
  }, [ctx.le, role])
  useEffect(() => { if (bp) { setRows(null); api(`/reports/bp-ledger?le=${ctx.le}&bp=${bp}`).then(setRows).catch(setError) } }, [ctx.le, bp])
  const shown = rows && role ? rows.filter((r) => r.bp_role === role) : rows
  return (
    <section>
      <div className="page-head">
        <h1>Partner ledger <small>{ctx.le} · {role === 'customer' ? 'FBL5N' : role === 'vendor' ? 'FBL1N' : 'FBL1N / FBL5N'}</small></h1>
        <div className="actions">
          <a className={`btn ${role === 'vendor' ? 'primary' : 'ghost'}`} href="#/bp?role=vendor">Vendors</a>
          <a className={`btn ${role === 'customer' ? 'primary' : 'ghost'}`} href="#/bp?role=customer">Customers</a>
          <select value={bp} onChange={(e) => setBp(e.target.value)} aria-label="Partner">
            {partners.map((p) => <option key={p.code} value={p.code}>{p.code} · {p.name}</option>)}
          </select>
        </div>
      </div>
      <ErrorBox error={error} />
      {!shown ? <p className="muted">{partners.length ? 'Loading…' : 'No partners in this LE.'}</p> : !shown.length ? <p className="empty">No postings for this partner.</p> : (
        <table className="grid">
          <thead><tr><th>Document</th><th>Role</th><th>Posting date</th><th>Due date</th><th className="num">Debit (INR)</th><th className="num">Credit (INR)</th><th className="num">Running balance</th></tr></thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={i}>
                <td className="mono">{r.doc_number}</td><td>{r.bp_role}</td><td>{r.posting_date}</td><td>{r.due_date}</td>
                <td className="num">{r.dc === 'D' ? fmtInr(r.amount_local) : ''}</td>
                <td className="num">{r.dc === 'C' ? fmtInr(r.amount_local) : ''}</td>
                <td className={`num ${Number(r.running_inr) < 0 ? 'cr' : ''}`}>{fmtInr(r.running_inr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ periods */
const GROUPS = ['operations', 'finance', 'close']

const ACCOUNT_TYPES = [['+', 'All account types'], ['A', 'Assets'], ['D', 'Customers'], ['K', 'Vendors'], ['M', 'Materials'], ['S', 'General ledger']]

export function Periods({ ctx }) {
  const [fy, setFy] = useState(fyNow())
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const load = () => api(`/periods/${ctx.le}/${fy}`).then(setRows).catch(setError)
  useEffect(() => { setRows(null); load() }, [ctx.le, fy]) // eslint-disable-line react-hooks/exhaustive-deps
  const canChange = ctx.can('period.manage', 'period.reopen')

  const [acct, setAcct] = useState('+')
  const toggle = async (period, group, open) => {
    let reason
    if (open) {
      reason = window.prompt(`Reason for opening period ${period} for ${group}? (required to reopen a closed period)`) || undefined
    }
    setBusy(true); setError(null)
    try { await api(`/periods/${ctx.le}/${fy}/${period}`, { method: 'POST', body: { roleGroup: group, open, reason, accountType: acct } }); await load() }
    catch (e) { setError(e) } finally { setBusy(false) }
  }
  const clearEntry = async (period, group) => {
    setBusy(true); setError(null)
    try { await api(`/periods/${ctx.le}/${fy}/${period}/${group}/${acct}`, { method: 'DELETE' }); await load() }
    catch (e) { setError(e) } finally { setBusy(false) }
  }

  return (
    <section>
      <div className="page-head">
        <h1>Posting periods <small>{ctx.le} · OB52</small></h1>
        <div className="actions">
          <select value={acct} onChange={(e) => setAcct(e.target.value)} aria-label="Account type">
            {ACCOUNT_TYPES.map(([k, l]) => <option key={k} value={k}>{k} · {l}</option>)}
          </select>
          <select value={fy} onChange={(e) => setFy(Number(e.target.value))} aria-label="Fiscal year">
            {FY_CHOICES.map((y) => <option key={y} value={y}>FY {fyLabel(y)}</option>)}
          </select>
        </div>
      </div>
      {!canChange && <div className="alert">Opening and closing periods needs period.manage; reopening a closed one needs period.reopen.</div>}
      <div className="alert">
        {acct === '+'
          ? <>“+” applies to every account type and must be open for any posting. Pick an account type above to close it separately (for example vendors while the rest stays open).</>
          : <>Entries for <b>{acct} · {ACCOUNT_TYPES.find(([k]) => k === acct)[1]}</b>. Without an entry the type follows “+”; an entry can only restrict, never open a period that “+” has closed.</>}
      </div>
      <ErrorBox error={error} />
      {!rows ? <p className="muted">Loading…</p> : !rows.length ? <p className="empty">FY {fyLabel(fy)} is not set up for {ctx.le}.</p> : (
        <table className="grid periods">
          <thead><tr><th>Period</th><th>Kind</th><th>From</th><th>To</th>{GROUPS.map((g) => <th key={g} className="c">{g}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.period} className={r.kind !== 'normal' ? 'tint' : ''}>
                <td className="mono">{r.period === 0 ? 'M' : r.period}</td>
                <td className="muted">{r.kind}</td><td>{r.start_date}</td><td>{r.end_date}</td>
                {GROUPS.map((g) => {
                  const base = r.open?.[g]
                  const entry = acct === '+' ? undefined : r.entries?.[g]?.[acct]
                  const open = entry === undefined ? base : entry
                  const follows = acct !== '+' && entry === undefined
                  const flagged = acct === '+' && Object.keys(r.entries?.[g] || {}).length > 0
                  return (
                    <td key={g} className="c">
                      <button className={`pill ${open ? 'on' : 'off'}${follows ? ' follows' : ''}`} disabled={!canChange || busy}
                              onClick={() => toggle(r.period, g, !open)} aria-label={`Period ${r.period} ${g} ${acct} ${open ? 'open' : 'closed'}`}>
                        {follows ? `+ ${open ? 'open' : 'closed'}` : open ? 'Open' : 'Closed'}
                      </button>
                      {acct !== '+' && entry !== undefined && canChange && (
                        <button className="link small" disabled={busy} onClick={() => clearEntry(r.period, g)} title="Remove entry; follow + again">×</button>)}
                      {flagged && <span className="muted small" title="Account-type entries exist"> {Object.entries(r.entries[g]).map(([k, v]) => `${k}${v ? '' : '✕'}`).join(' ')}</span>}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small">M = migration period for opening balances. Periods 13 to 16 take year-end adjustments dated 31 March.</p>
    </section>
  )
}

export { fmtAmt }
