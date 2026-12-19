import { useEffect, useMemo, useState } from 'react'
import { api, fmtAmt, fmtInr, sum2, today } from './api'

export function StatusBadge({ status, reversed }) {
  return (
    <span className={`badge s-${status}`}>
      {status}{reversed ? ' · reversed' : ''}
    </span>
  )
}

export function ErrorBox({ error }) {
  if (!error) return null
  return (
    <div className="alert error" role="alert">
      {error.code && <code>{error.code}</code>} {error.message}
      {error.issues && (
        <ul>{error.issues.map((i, k) => <li key={k}>{i.path?.join('.')}: {i.message}</li>)}</ul>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ list */
export function JournalList({ ctx, status }) {
  const [rows, setRows] = useState(null)
  const [filter, setFilter] = useState(status || '')
  const [error, setError] = useState(null)
  useEffect(() => {
    setRows(null)
    api(`/journals?le=${ctx.le}${filter ? `&status=${filter}` : ''}`).then(setRows).catch(setError)
  }, [ctx.le, filter])
  return (
    <section>
      <div className="page-head">
        <h1>Journals <small>{ctx.le}</small></h1>
        <div className="actions">
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Status filter">
            <option value="">All statuses</option>
            <option value="draft">Draft</option>
            <option value="submitted">Submitted</option>
            <option value="rejected">Rejected</option>
            <option value="posted">Posted</option>
          </select>
          <a className="btn primary" href="#/journal/new">New journal</a>
        </div>
      </div>
      <ErrorBox error={error} />
      {!rows ? <p className="muted">Loading…</p> : !rows.length ? <p className="empty">No journals yet.</p> : (
        <table className="grid">
          <thead><tr>
            <th>Number</th><th>Type</th><th>Status</th><th>Posting date</th><th>Reference</th>
            <th>Text</th><th>Entered by</th><th className="num">Total (INR)</th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.doc_id} onClick={() => { window.location.hash = `/journal/${r.doc_id}` }} className="click">
                <td className="mono">{r.doc_number || <span className="muted">Draft {r.draft_ref}</span>}</td>
                <td>{r.doc_type}</td>
                <td><StatusBadge status={r.status} reversed={r.reversed} /></td>
                <td>{r.posting_date}</td>
                <td>{r.reference}</td>
                <td className="clip">{r.header_text}</td>
                <td>{r.created_by_name}</td>
                <td className="num">{fmtInr(r.total_inr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ entry */
const blankLine = () => ({ accountCode: '', dc: 'D', amount: '', businessPlaceCode: '', profitCentreCode: '',
  costCentreCode: '', bpKey: '', dueDate: '', text: '' })

export function JournalEntry({ ctx }) {
  const [lk, setLk] = useState(null)
  const [head, setHead] = useState({ docDate: today(), postingDate: today(), currency: 'INR', reference: '', headerText: '' })
  const [lines, setLines] = useState([blankLine(), blankLine()])
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api(`/lookups?le=${ctx.le}`).then((l) => {
      setLk(l)
      const bp = l.businessPlaces[0]?.code || ''
      setLines((ls) => ls.map((x) => ({ ...x, businessPlaceCode: x.businessPlaceCode || bp })))
    }).catch(setError)
  }, [ctx.le])

  const acct = useMemo(() => Object.fromEntries((lk?.accounts || []).map((a) => [a.code, a])), [lk])
  const debit = sum2(lines.filter((l) => l.dc === 'D').map((l) => l.amount))
  const credit = sum2(lines.filter((l) => l.dc === 'C').map((l) => l.amount))
  const diff = sum2([debit]) === sum2([credit]) ? null
    : (Number(debit) - Number(credit)).toFixed(2)

  const set = (i, patch) => setLines((ls) => ls.map((l, k) => {
    if (k !== i) return l
    const n = { ...l, ...patch }
    const a = acct[n.accountCode]
    if (a && !a.is_pnl) n.costCentreCode = ''
    if (a && a.recon === 'none') { n.bpKey = ''; n.dueDate = '' }
    if (patch.profitCentreCode !== undefined) n.costCentreCode = ''
    return n
  }))

  // Solve the last line so the journal balances, using exact paise arithmetic.
  const balanceLast = () => {
    if (!diff) return
    const last = lines.length - 1
    const others = lines.slice(0, last)
    const d = sum2(others.filter((l) => l.dc === 'D').map((l) => l.amount))
    const c = sum2(others.filter((l) => l.dc === 'C').map((l) => l.amount))
    const toP = (s) => BigInt(s.replace('.', ''))
    const net = toP(d) - toP(c)                      // > 0: last line must be a credit
    if (net === 0n) return
    const abs = (net < 0n ? -net : net).toString().padStart(3, '0')
    set(last, { amount: `${abs.slice(0, -2)}.${abs.slice(-2)}`, dc: net > 0n ? 'C' : 'D' })
  }

  const save = async (submit) => {
    setBusy(true); setError(null)
    try {
      const body = {
        leCode: ctx.le, docType: 'JV', ...head,
        reference: head.reference || undefined, headerText: head.headerText || undefined,
        lines: lines.filter((l) => l.accountCode || l.amount).map((l) => {
          const [bpCode, bpRole] = l.bpKey ? l.bpKey.split('|') : []
          return {
            accountCode: l.accountCode, dc: l.dc, amount: l.amount, businessPlaceCode: l.businessPlaceCode,
            profitCentreCode: l.profitCentreCode, costCentreCode: l.costCentreCode || undefined,
            bpCode, bpRole, dueDate: l.dueDate || undefined, text: l.text || undefined,
          }
        }),
      }
      const d = await api('/journals', { method: 'POST', body })
      if (submit) {
        try { await api(`/journals/${d.doc_id}/submit`, { method: 'POST' }) }
        catch (e) { window.location.hash = `/journal/${d.doc_id}?err=${encodeURIComponent(`${e.code || ''} ${e.message}`)}`; return }
      }
      window.location.hash = `/journal/${d.doc_id}`
    } catch (e) { setError(e) } finally { setBusy(false) }
  }

  if (!lk) return <div><ErrorBox error={error} /><p className="muted">Loading lookups…</p></div>
  return (
    <section>
      <div className="page-head">
        <h1>New journal <small>{ctx.le} · FB50</small></h1>
      </div>
      <div className="card head-form">
        <label className="field"><span>Document date</span>
          <input type="date" value={head.docDate} onChange={(e) => setHead({ ...head, docDate: e.target.value })} /></label>
        <label className="field"><span>Posting date</span>
          <input type="date" value={head.postingDate} onChange={(e) => setHead({ ...head, postingDate: e.target.value })} /></label>
        <label className="field"><span>Currency</span>
          <select value={head.currency} onChange={(e) => setHead({ ...head, currency: e.target.value })}>
            {['INR', 'USD', 'EUR', 'GBP', 'AED'].map((c) => <option key={c}>{c}</option>)}
          </select></label>
        <label className="field"><span>Reference</span>
          <input maxLength={35} value={head.reference} onChange={(e) => setHead({ ...head, reference: e.target.value })} /></label>
        <label className="field wide"><span>Header text</span>
          <input maxLength={500} value={head.headerText} onChange={(e) => setHead({ ...head, headerText: e.target.value })} /></label>
      </div>

      <div className="scroll-x">
      <table className="grid entry">
        <thead><tr>
          <th>#</th><th>Account</th><th>D/C</th><th className="num">Amount ({head.currency})</th><th>Business place</th>
          <th>Profit centre</th><th>Cost centre</th><th>Partner</th><th>Due date</th><th>Line text</th><th></th>
        </tr></thead>
        <tbody>
          {lines.map((l, i) => {
            const a = acct[l.accountCode]
            const ccs = lk.costCentres.filter((c) => c.profit_centre_code === l.profitCentreCode)
            const bps = a && a.recon !== 'none' ? lk.partners.filter((p) => p.role === a.recon) : []
            return (
              <tr key={i}>
                <td className="muted">{i + 1}</td>
                <td>
                  <select value={l.accountCode} onChange={(e) => set(i, { accountCode: e.target.value })} aria-label={`Line ${i + 1} account`}>
                    <option value="">Select…</option>
                    {lk.accounts.map((x) => <option key={x.code} value={x.code}>{x.code} · {x.name}</option>)}
                  </select>
                </td>
                <td>
                  <select value={l.dc} onChange={(e) => set(i, { dc: e.target.value })} aria-label={`Line ${i + 1} debit or credit`}>
                    <option value="D">Dr</option><option value="C">Cr</option>
                  </select>
                </td>
                <td><input className="num" inputMode="decimal" value={l.amount} placeholder="0.00"
                           onChange={(e) => set(i, { amount: e.target.value.replace(/[^\d.]/g, '') })} aria-label={`Line ${i + 1} amount`} /></td>
                <td>
                  <select value={l.businessPlaceCode} onChange={(e) => set(i, { businessPlaceCode: e.target.value })}>
                    {lk.businessPlaces.map((b) => <option key={b.code} value={b.code}>{b.code}</option>)}
                  </select>
                </td>
                <td>
                  <select value={l.profitCentreCode} onChange={(e) => set(i, { profitCentreCode: e.target.value })}>
                    <option value="">Select…</option>
                    {lk.profitCentres.map((p) => <option key={p.code} value={p.code}>{p.code} · {p.name}</option>)}
                  </select>
                </td>
                <td>
                  <select value={l.costCentreCode} disabled={!a?.is_pnl} onChange={(e) => set(i, { costCentreCode: e.target.value })}
                          title={a && !a.is_pnl ? 'Balance sheet accounts take no cost centre' : ''}>
                    <option value="">{a?.is_pnl ? 'Select…' : '—'}</option>
                    {ccs.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
                  </select>
                </td>
                <td>
                  <select value={l.bpKey} disabled={!bps.length} onChange={(e) => set(i, { bpKey: e.target.value })}>
                    <option value="">{bps.length ? 'Select…' : '—'}</option>
                    {bps.map((p) => <option key={p.code + p.role} value={`${p.code}|${p.role}`}>{p.code} · {p.name}</option>)}
                  </select>
                </td>
                <td><input type="date" value={l.dueDate} disabled={!bps.length} onChange={(e) => set(i, { dueDate: e.target.value })} /></td>
                <td><input value={l.text} maxLength={200} onChange={(e) => set(i, { text: e.target.value })} /></td>
                <td>{lines.length > 2 && <button className="btn icon" title="Remove line" onClick={() => setLines(lines.filter((_, k) => k !== i))}>×</button>}</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={3}><button className="btn ghost" onClick={() => setLines([...lines, { ...blankLine(), businessPlaceCode: lk.businessPlaces[0]?.code || '' }])}>+ Add line</button></td>
            <td className="num" colSpan={8}>
              <span className="tot">Debit <b>{fmtAmt(debit, head.currency)}</b></span>
              <span className="tot">Credit <b>{fmtAmt(credit, head.currency)}</b></span>
              {diff
                ? <span className="tot bad">Difference <b>{fmtAmt(Math.abs(diff), head.currency)}</b>
                    <button className="btn link" onClick={balanceLast}>balance on last line</button></span>
                : <span className="tot ok">Balanced</span>}
            </td>
          </tr>
        </tfoot>
      </table>
      </div>

      <ErrorBox error={error} />
      <div className="actions end">
        <a className="btn ghost" href="#/journals">Cancel</a>
        <button className="btn" disabled={busy} onClick={() => save(false)}>Save draft</button>
        <button className="btn primary" disabled={busy || !!diff || debit === '0.00'} onClick={() => save(true)}>Save and submit for approval</button>
      </div>
      <p className="muted small">The journal gets its number only when a checker approves it. Journals above INR {fmtInr(ctx.threshold)} in this LE need a Senior Approver.</p>
    </section>
  )
}

/* ------------------------------------------------------------------ view */
export function JournalView({ ctx, id }) {
  const [doc, setDoc] = useState(null)
  const [error, setError] = useState(() => {
    const m = /err=([^&]+)/.exec(window.location.hash)
    return m ? { message: decodeURIComponent(m[1]) } : null
  })
  const [note, setNote] = useState('')
  const [rvDate, setRvDate] = useState(today())
  const [busy, setBusy] = useState(false)

  const load = () => api(`/journals/${id}`).then(setDoc).catch(setError)
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (verb, body) => {
    setBusy(true); setError(null)
    try {
      const r = await api(`/journals/${id}/${verb}`, { method: 'POST', body })
      if (verb === 'reverse') window.location.hash = `/journal/${r.doc_id}`
      else setDoc(r)
    } catch (e) { setError(e) } finally { setBusy(false) }
  }

  if (!doc) return <div><ErrorBox error={error} /><p className="muted">Loading…</p></div>
  const mine = doc.created_by === ctx.me.user_id
  const canSubmit = ['draft', 'rejected'].includes(doc.status) && ctx.can('accountant', 'approver', 'senior_approver', 'finance_controller')
  const totalInr = Number(sum2(doc.lines.filter((l) => l.dc === 'D').map((l) => l.amount_local)))
  const needsSenior = totalInr > ctx.threshold
  const canApprove = doc.status === 'submitted' && !mine &&
    (needsSenior ? ctx.can('senior_approver') : ctx.can('approver', 'senior_approver'))
  const blockedBySize = doc.status === 'submitted' && !mine && needsSenior && ctx.can('approver') && !ctx.can('senior_approver')
  const canReverse = doc.status === 'posted' && doc.doc_type === 'JV' && !doc.reversed_by && ctx.can('approver', 'senior_approver', 'finance_controller')
  const debit = sum2(doc.lines.filter((l) => l.dc === 'D').map((l) => l.amount_doc))
  const credit = sum2(doc.lines.filter((l) => l.dc === 'C').map((l) => l.amount_doc))

  return (
    <section>
      <div className="page-head">
        <h1>
          {doc.doc_number ? <span className="mono">{doc.doc_number}</span> : <>Draft {doc.draft_ref}</>}
          {' '}<StatusBadge status={doc.status} reversed={!!doc.reversed_by} />
        </h1>
        <a className="btn ghost" href="#/journals">Back to journals</a>
      </div>

      <div className="card facts">
        <div><span>Type</span>{doc.doc_type}</div>
        <div><span>Legal entity</span>{doc.le_code}</div>
        <div><span>Document date</span>{doc.doc_date}</div>
        <div><span>Posting date</span>{doc.posting_date}</div>
        <div><span>Period</span>{doc.period !== null ? `${doc.period} / FY ${doc.fiscal_year}-${String((doc.fiscal_year + 1) % 100).padStart(2, '0')}` : '—'}</div>
        <div><span>Currency</span>{doc.doc_currency}{doc.doc_rate && doc.doc_currency !== 'INR' ? ` @ ${doc.doc_rate}` : ''}</div>
        <div><span>Reference</span>{doc.reference || '—'}</div>
        <div className="wide"><span>Text</span>{doc.header_text || '—'}</div>
        {doc.approval_note && <div className="wide"><span>Checker note</span>{doc.approval_note}</div>}
        {doc.reverses_doc && <div className="wide"><span>Reverses</span><a href={`#/journal/${doc.reverses_doc}`}>{doc.reference}</a></div>}
        {doc.reversed_by && <div className="wide"><span>Reversed by</span><a href={`#/journal/${doc.reversed_by}`}>open reversal</a></div>}
      </div>

      <table className="grid">
        <thead><tr>
          <th>#</th><th>Account</th><th>Business place</th><th>Profit centre</th><th>Segment</th><th>Cost centre</th>
          <th>Partner</th><th>Due</th><th className="num">Debit ({doc.doc_currency})</th><th className="num">Credit ({doc.doc_currency})</th>
          <th className="num">INR</th><th className="num">{ctx.groupCurrency}</th>
        </tr></thead>
        <tbody>
          {doc.lines.map((l) => (
            <tr key={l.line_no}>
              <td className="muted">{l.line_no}</td>
              <td><span className="mono">{l.account_code}</span> {l.account_name}{l.line_text && <div className="muted small">{l.line_text}</div>}</td>
              <td>{l.business_place_code}</td><td>{l.profit_centre_code}</td><td>{l.segment_code}</td>
              <td>{l.cost_centre_code}</td><td>{l.bp_code && `${l.bp_code} (${l.bp_role})`}</td><td className="nowrap">{l.due_date}</td>
              <td className="num">{l.dc === 'D' ? fmtAmt(l.amount_doc, doc.doc_currency) : ''}</td>
              <td className="num">{l.dc === 'C' ? fmtAmt(l.amount_doc, doc.doc_currency) : ''}</td>
              <td className="num muted">{fmtInr(l.amount_local)}</td>
              <td className="num muted">{fmtAmt(l.amount_group, ctx.groupCurrency)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr>
          <td colSpan={8} />
          <td className="num"><b>{fmtAmt(debit, doc.doc_currency)}</b></td>
          <td className="num"><b>{fmtAmt(credit, doc.doc_currency)}</b></td>
          <td colSpan={2} />
        </tr></tfoot>
      </table>

      <ErrorBox error={error} />

      {(canSubmit || canApprove || canReverse) && (
        <div className="card act-panel">
          {canSubmit && (
            <div className="actions">
              <span className="muted">Ready? Submitting runs every posting check and sends it to a checker.</span>
              <button className="btn primary" disabled={busy} onClick={() => act('submit')}>Submit for approval</button>
            </div>
          )}
          {canApprove && (
            <div className="actions">
              <input placeholder="Note for the maker (required to reject)" value={note} onChange={(e) => setNote(e.target.value)} className="grow" />
              <button className="btn danger" disabled={busy || !note.trim()} onClick={() => act('reject', { note })}>Reject</button>
              <button className="btn primary" disabled={busy} onClick={() => act('approve', { note: note || undefined })}>Approve and post</button>
            </div>
          )}
          {canReverse && (
            <div className="actions">
              <span className="muted">Posted documents are never edited. Reverse and post a fresh journal instead.</span>
              <label className="field inline"><span>Reversal date</span>
                <input type="date" value={rvDate} onChange={(e) => setRvDate(e.target.value)} /></label>
              <button className="btn danger" disabled={busy} onClick={() => act('reverse', { postingDate: rvDate })}>Reverse document</button>
            </div>
          )}
        </div>
      )}
      {doc.status === 'submitted' && mine && <p className="muted">Waiting for a checker. You cannot approve your own journal.</p>}
      {blockedBySize && (
        <div className="alert">
          This journal totals INR {fmtInr(totalInr)}, above the {ctx.le} limit of INR {fmtInr(ctx.threshold)}. A Senior Approver must approve it.
        </div>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ inbox */
export function Inbox({ ctx }) {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => { api(`/journals?le=${ctx.le}&inbox=1`).then(setRows).catch(setError) }, [ctx.le])
  const approver = ctx.can('approver', 'senior_approver')
  return (
    <section>
      <div className="page-head"><h1>Approval inbox <small>{ctx.le} · FBV0</small></h1></div>
      {!approver && <div className="alert">You hold no approver role in {ctx.le}, so you can view but not approve.</div>}
      <ErrorBox error={error} />
      {!rows ? <p className="muted">Loading…</p> : !rows.length ? <p className="empty">Nothing waiting for approval.</p> : (
        <table className="grid">
          <thead><tr><th>Draft</th><th>Type</th><th>Posting date</th><th>Reference</th><th>Text</th><th>Maker</th><th className="num">Total (INR)</th><th>Needs</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.doc_id} className="click" onClick={() => { window.location.hash = `/journal/${r.doc_id}` }}>
                <td className="mono">{r.draft_ref}</td><td>{r.doc_type}</td><td>{r.posting_date}</td><td>{r.reference}</td>
                <td className="clip">{r.header_text}</td><td>{r.created_by_name}</td><td className="num">{fmtInr(r.total_inr)}</td>
                <td>{Number(r.total_inr) > ctx.threshold ? <span className="badge s-warn">Senior Approver</span> : 'Approver'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
