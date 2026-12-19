import { useEffect, useRef, useState } from 'react'
import { api, apiDownload, fmtInr } from './api'
import { ErrorBox } from './journals'

/* ================================================================== migration cockpit (LTMC) */
const UPLOADS = [
  { kind: 'gl', title: 'GL balances', help: 'Accounts other than customer and vendor control accounts. Debit positive, credit negative.' },
  { kind: 'open_items', title: 'Customer and vendor open items', help: 'One row per unpaid invoice or advance, with its due date.' },
  { kind: 'legacy_tb', title: 'Legacy trial balance', help: 'For comparison only. It does not post anything.' },
]

function Upload({ le, kind, title, help, disabled, onDone }) {
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [result, setResult] = useState(null)
  const form = useRef(null)
  const send = async (e) => {
    e.preventDefault(); if (!file) return
    setBusy(true); setError(null); setResult(null)
    try {
      const r = await api(`/migration/${le}/upload`, { method: 'POST', body: { kind, fileName: file.name, csv: await file.text() } })
      setResult(r); setFile(null); form.current?.reset(); onDone()
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  return (
    <div className="card upload">
      <h3 className="h3">{title}</h3>
      <p className="muted small">{help}</p>
      <form ref={form} className="actions" onSubmit={send}>
        <button type="button" className="btn link" onClick={() => apiDownload(`/migration/templates/${kind}`, `opening-${kind.replace('_', '-')}-template.csv`)}>Download template</button>
        <input type="file" accept=".csv,text/csv" disabled={disabled} onChange={(e) => setFile(e.target.files?.[0] || null)} aria-label={`${title} file`} />
        <button className="btn" disabled={disabled || !file || busy}>{busy ? 'Checking…' : 'Upload'}</button>
      </form>
      {result && (
        <div className="alert ok small">
          {result.kind === 'legacy_tb' ? `${result.rows} accounts loaded for comparison.` : `${result.rows} rows staged as one document (${result.lines} lines, clearing included).`}
        </div>
      )}
      {error && (
        <div className="alert error small">
          <code>{error.code}</code> {error.message}
          {error.rows?.length > 0 && (
            <table className="grid compact errors">
              <thead><tr><th>Row</th><th>Problem</th></tr></thead>
              <tbody>{error.rows.map((r, i) => <tr key={i}><td className="num">{r.row || '—'}</td><td>{r.message}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      )}
    </div>
  )
}

export function Migration({ ctx }) {
  const [st, setSt] = useState(null)
  const [error, setError] = useState(null)
  const [ack, setAck] = useState(false)
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () => api(`/migration/${ctx.le}/status`).then(setSt).catch(setError)
  useEffect(() => { load() }, [ctx.le]) // eslint-disable-line react-hooks/exhaustive-deps
  const can = ctx.can('migration.manage')

  const accept = async () => {
    setBusy(true); setError(null)
    try { await api(`/migration/${ctx.le}/accept`, { method: 'POST', body: { acknowledge: ack, note: note || undefined } }); await load(); ctx.reloadMe() }
    catch (e) { setError(e) } finally { setBusy(false) }
  }
  const reset = async () => {
    if (!window.confirm('Delete every staged opening balance document and the legacy trial balance of this LE? You can then upload again.')) return
    setBusy(true); setError(null)
    try { await api(`/migration/${ctx.le}/reset`, { method: 'POST', body: { reason } }); setReason(''); await load() }
    catch (e) { setError(e) } finally { setBusy(false) }
  }

  if (!st) return <div><ErrorBox error={error} /><p className="muted">Loading…</p></div>
  const differences = st.compare.filter((r) => r.difference !== null && Number(r.difference) !== 0)
  return (
    <section>
      <div className="page-head">
        <h1>Opening balances <small>{ctx.le} · LTMC</small></h1>
        <span className={`badge ${st.locked ? 's-posted' : st.staged ? 's-submitted' : ''}`}>
          {st.locked ? 'Accepted' : st.staged ? `${st.staged} staged` : 'Nothing loaded'}
        </span>
      </div>
      <div className="alert">
        Cut-over date <b>{st.cutoverDate || 'not set'}</b>. The old accounting system is independent of this platform:
        upload its balances, review the checks, then <b>accept</b> the load as it is or <b>delete it and upload again</b>.
        After acceptance, balances are corrected only with an evidenced correction (OC) raised from an opening balance document.
      </div>
      {!can && <div className="alert">You can view this page; loading and accepting need migration.manage.</div>}
      <ErrorBox error={error} />

      {st.locked && st.accepted && (
        <div className="card">
          <h3 className="h3">Accepted</h3>
          <p>By <b>{st.accepted.by}</b> on {new Date(st.accepted.occurred_at).toLocaleString('en-IN')}.{st.accepted.note && <> Note: “{st.accepted.note}”</>}</p>
        </div>
      )}

      {!st.locked && (
        <div className="upload-grid">
          {UPLOADS.map((u) => <Upload key={u.kind} le={ctx.le} {...u} disabled={!can} onDone={load} />)}
        </div>
      )}

      <div className="two-col">
        <div className="card">
          <h3 className="h3">Checks</h3>
          <ul className="checks">
            {st.checks.map((c) => (
              <li key={c.key} className={c.ok ? 'ok' : c.blocking ? 'block' : 'warn'}>
                <span className="mark">{c.ok ? '✓' : c.blocking ? '✕' : '!'}</span>{c.text}
                {!c.ok && !c.blocking && <span className="muted small"> (acknowledge to accept)</span>}
                {!c.ok && c.blocking && <span className="muted small"> (must be fixed)</span>}
              </li>
            ))}
          </ul>
        </div>
        <div className="card">
          <h3 className="h3">Staged documents</h3>
          {!st.docs.length ? <p className="muted">None yet.</p> : (
            <table className="grid compact">
              <thead><tr><th>Document</th><th>Source</th><th className="num">Lines</th><th className="num">Total (INR)</th></tr></thead>
              <tbody>
                {st.docs.map((d) => (
                  <tr key={d.doc_id} className="click" onClick={() => { window.location.hash = `/journal/${d.doc_id}` }}>
                    <td className="mono">{d.doc_number || `Draft ${d.draft_ref}`}</td>
                    <td className="clip">{d.header_text}</td>
                    <td className="num">{d.lines}</td>
                    <td className="num">{fmtInr(d.total_inr)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {st.compare.length > 0 && (
        <>
          <h3 className="h3 spaced">Comparison with the legacy trial balance {differences.length > 0 && <span className="badge s-warn">{differences.length} differ</span>}</h3>
          <table className="grid">
            <thead><tr><th>Account</th><th className="num">Legacy (INR)</th><th className="num">Loaded (INR)</th><th className="num">Difference</th></tr></thead>
            <tbody>
              {st.compare.map((r) => {
                const diff = r.difference === null ? null : Number(r.difference)
                return (
                  <tr key={r.account_code} className={diff ? 'diff' : ''}>
                    <td className="mono">{r.account_code}</td>
                    <td className="num">{r.legacy_inr === null ? <span className="muted">not in legacy TB</span> : fmtInr(r.legacy_inr)}</td>
                    <td className="num">{fmtInr(r.loaded_inr)}</td>
                    <td className="num">{diff === null ? '—' : diff === 0 ? <span className="ok-text">0.00</span> : <b className="bad-text">{fmtInr(r.difference)}</b>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </>
      )}

      {can && !st.locked && (
        <div className="card act-panel decide">
          <h3 className="h3">Decision</h3>
          {st.needsAcknowledgement && (
            <>
              <label className="ack">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                I have reviewed the checks marked “!” and accept the load as uploaded.
              </label>
              <textarea placeholder="Note for the record: why the load is accepted as it is (at least 10 characters)" value={note}
                        onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} />
            </>
          )}
          <div className="actions">
            <button className="btn primary" disabled={busy || !st.canAccept || (st.needsAcknowledgement && (!ack || note.trim().length < 10))} onClick={accept}>
              Accept and post the load
            </button>
            <span className="grow" />
            <input placeholder="Reason for deleting" value={reason} onChange={(e) => setReason(e.target.value)} style={{ width: 260 }} />
            <button className="btn danger" disabled={busy || (!st.staged && !st.legacy_rows) || reason.trim().length < 5} onClick={reset}>Delete for reload</button>
          </div>
          <p className="muted small">Accepting posts every staged document with its opening balance number and closes the migration period for good.</p>
        </div>
      )}
    </section>
  )
}

/* ================================================================== GST number series (FBN1) */
const FORMATS = {
  slash: { label: 'With separators', example: (fy) => `INV/${fy}/` },
  plain: { label: 'Without separators', example: (fy) => `INV${fy}` },
  number: { label: 'Number only', example: () => '' },
}

export function GstSeries({ ctx }) {
  const fyNow = (() => { const d = new Date(); return d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1 })()
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [form, setForm] = useState({ businessPlaceCode: '', fiscalYear: fyNow, docKind: 'INV', format: 'slash', prefix: '', seqWidth: 5 })
  const [check, setCheck] = useState(null)
  const [saved, setSaved] = useState(null)
  const load = () => api(`/admin/gst-series`).then((d) => {
    setData(d)
    setForm((f) => (f.businessPlaceCode ? f : { ...f, businessPlaceCode: d.places[0]?.code || '', prefix: FORMATS.slash.example(fyShort(fyNow)) }))
  }).catch(setError)
  useEffect(() => { load() }, [])
  const fyShort = (y) => `${String(y % 100).padStart(2, '0')}${String((y + 1) % 100).padStart(2, '0')}`

  // live check, debounced
  useEffect(() => {
    if (!form.businessPlaceCode) return
    setCheck(null)
    const t = setTimeout(() => {
      api('/admin/gst-series/check', { method: 'POST', body: payload() })
        .then((r) => setCheck({ ok: true, ...r })).catch((e) => setCheck({ ok: false, code: e.code, message: e.message }))
    }, 350)
    return () => clearTimeout(t)
  }, [form]) // eslint-disable-line react-hooks/exhaustive-deps

  const payload = () => ({ businessPlaceCode: form.businessPlaceCode, fiscalYear: Number(form.fiscalYear), docKind: form.docKind,
    prefix: form.format === 'number' ? '' : form.prefix, seqWidth: Number(form.seqWidth) })
  const setFormat = (format) => setForm({ ...form, format, prefix: FORMATS[format].example(fyShort(form.fiscalYear)) })
  const onPrefix = (v) => {
    let p = v.toUpperCase().replace(/[^A-Z0-9/-]/g, '')
    if (form.format === 'plain') p = p.replace(/[/-]/g, '')
    setForm({ ...form, prefix: p })
  }
  const save = async () => {
    setError(null); setSaved(null)
    try { await api('/admin/gst-series', { method: 'POST', body: payload() }); setSaved(`Series saved for ${form.businessPlaceCode}.`); await load() }
    catch (e) { setError(e) }
  }
  const toggle = async (s) => { try { await api(`/admin/gst-series/${s.series_id}`, { method: 'PUT', body: { active: !s.active } }); await load() } catch (e) { setError(e) } }

  if (!data) return <div><ErrorBox error={error} /><p className="muted">Loading…</p></div>
  const place = data.places.find((p) => p.code === form.businessPlaceCode)
  return (
    <section>
      <div className="page-head"><h1>GST document series <small>FBN1</small></h1></div>
      <div className="alert">
        Each GSTIN keeps its own series. A number can never repeat within a GSTIN and financial year: prefixes of one GSTIN
        may not start one another, and a number-only series must be that GSTIN's only series for the year.
        At most 16 characters, letters, digits, “/” and “-” (CGST Rule 46(b)). The full printed number is what GSTR-1 and e-invoices carry.
      </div>
      <ErrorBox error={error} />
      {saved && <div className="alert ok">{saved}</div>}
      {ctx.can('master.manage') && (
        <div className="card series-form">
          <div className="head-form">
            <label className="field"><span>GSTIN</span>
              <select value={form.businessPlaceCode} onChange={(e) => setForm({ ...form, businessPlaceCode: e.target.value })}>
                {data.places.map((p) => <option key={p.code} value={p.code}>{p.code} · {p.gstin}</option>)}
              </select></label>
            <label className="field"><span>Financial year</span>
              <select value={form.fiscalYear} onChange={(e) => setForm({ ...form, fiscalYear: Number(e.target.value) })}>
                {[fyNow, fyNow + 1].map((y) => <option key={y} value={y}>{y}-{String((y + 1) % 100).padStart(2, '0')}</option>)}
              </select></label>
            <label className="field"><span>Document</span>
              <select value={form.docKind} onChange={(e) => setForm({ ...form, docKind: e.target.value })}>
                {data.kinds.map((k) => <option key={k.code} value={k.code}>{k.code} · {k.name}</option>)}
              </select></label>
            <label className="field"><span>Format</span>
              <select value={form.format} onChange={(e) => setFormat(e.target.value)}>
                {Object.entries(FORMATS).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}
              </select></label>
            <label className="field"><span>Prefix</span>
              <input className="mono" value={form.format === 'number' ? '' : form.prefix} disabled={form.format === 'number'}
                     onChange={(e) => onPrefix(e.target.value)} maxLength={15} /></label>
            <label className="field"><span>Digits</span>
              <input type="number" min={1} max={16} value={form.seqWidth} onChange={(e) => setForm({ ...form, seqWidth: e.target.value })} /></label>
          </div>
          <div className="preview">
            {!check ? <span className="muted">Checking…</span> : check.ok ? (
              <>
                <span>First number <b className="mono">{check.first_number}</b></span>
                <span>Last <b className="mono">{check.last_number}</b></span>
                <span>{check.length} of 16 characters</span>
                <span className="ok-text">No collision with other series of {place?.gstin}</span>
              </>
            ) : <span className="bad-text"><code>{check.code}</code> {check.message}</span>}
            <span className="grow" />
            <button className="btn primary" disabled={!check?.ok} onClick={save}>Save series</button>
          </div>
        </div>
      )}
      {!data.series.length ? <p className="empty">No GST series yet.</p> : (
        <table className="grid">
          <thead><tr><th>GSTIN</th><th>FY</th><th>Document</th><th>Format</th><th>Next number</th><th className="num">Left</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {data.series.map((s) => (
              <tr key={s.series_id}>
                <td>{s.business_place_code} <span className="muted small">{s.gstin}</span></td>
                <td>{s.fiscal_year}-{String((s.fiscal_year + 1) % 100).padStart(2, '0')}</td>
                <td>{s.doc_kind} <span className="muted small">{s.doc_kind_name}</span></td>
                <td className="mono">{s.prefix || <span className="muted">number only</span>} + {s.seq_width} digits</td>
                <td className="mono">{s.first_number}</td>
                <td className="num">{Number(s.capacity).toLocaleString('en-IN')}</td>
                <td>{s.active ? <span className="badge s-posted">Active</span> : <span className="badge">Inactive</span>}</td>
                <td>{ctx.can('master.manage') && <button className="btn ghost" onClick={() => toggle(s)}>{s.active ? 'Deactivate' : 'Activate'}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

/* ================================================================== org structure (OX18) */
export function OrgStructure({ ctx }) {
  const [data, setData] = useState(null)
  const [cat, setCat] = useState(null)
  const [ccs, setCcs] = useState(null)
  const [pc, setPc] = useState(null)
  const [error, setError] = useState(null)
  const [note, setNote] = useState(null)
  const [tpl, setTpl] = useState({ letter: 'A', num: '', name: '', unitSegments: '' })
  const canEdit = ctx.can('master.manage')
  const load = () => Promise.all([api('/org/structure'), api('/org/cc-catalogue')])
    .then(([s, c]) => { setData(s); setCat(c) }).catch(setError)
  useEffect(() => { load() }, [])
  const openPc = (code) => { setPc(code); setCcs(null); api(`/org/cost-centres?pc=${encodeURIComponent(code)}`).then(setCcs).catch(setError) }
  const generate = async (code) => {
    setError(null); setNote(null)
    try {
      const r = await api(`/org/profit-centres/${encodeURIComponent(code)}/cost-centres/generate`, { method: 'POST', body: {} })
      setNote(r.created ? `${r.created} cost centre${r.created > 1 ? 's' : ''} created for ${code}.` : `${code} already has every catalogue cost centre.`)
      await load(); openPc(code)
    } catch (e) { setError(e) }
  }
  const saveTpl = async (e) => {
    e.preventDefault(); setError(null); setNote(null)
    const unitSegments = tpl.unitSegments.trim() ? tpl.unitSegments.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean) : null
    try {
      await api('/org/cc-catalogue/templates', { method: 'POST', body: { letter: tpl.letter, num: tpl.num, name: tpl.name, unitSegments } })
      setNote(`Template ${tpl.letter}${tpl.num} saved.`); setTpl({ ...tpl, num: '', name: '' }); await load()
    } catch (err) { setError(err) }
  }

  if (!data || !cat) return <div><ErrorBox error={error} /><p className="muted">Loading…</p></div>
  const dept = Object.fromEntries(cat.departments.map((d) => [d.letter, d.name]))
  return (
    <section>
      <div className="page-head"><h1>Organisation structure <small>OX18</small></h1></div>
      <div className="alert">
        Structured codes: plant = two digits + LE short code, profit centre = plant + unit segment + product segment,
        cost centre = profit centre + department letter + two digits.
      </div>
      <ErrorBox error={error} />
      {note && <div className="alert ok">{note}</div>}

      <h2>Legal entities and business places</h2>
      <table className="grid">
        <thead><tr><th>LE</th><th>Short</th><th>Business place</th><th>GSTIN</th><th>State</th><th>SAP code</th><th>TDS section</th></tr></thead>
        <tbody>
          {data.businessPlaces.map((b) => {
            const le = data.legalEntities.find((l) => l.code === b.le)
            return (
              <tr key={b.code}>
                <td>{b.le} <span className="muted small">{le?.name}</span></td>
                <td className="mono">{le?.short_code || <span className="muted">-</span>}</td>
                <td>{b.code} <span className="muted small">{b.name}</span></td>
                <td className="mono">{b.gstin}</td><td>{b.state_code}</td>
                <td className="mono">{b.sap_code || <span className="muted">-</span>}</td>
                <td className="mono">{b.tds_section || <span className="muted">-</span>}</td>
              </tr>)
          })}
        </tbody>
      </table>

      <h2>Plants</h2>
      <table className="grid">
        <thead><tr><th>Plant</th><th>Name</th><th>LE</th><th>Business place</th><th>Function</th></tr></thead>
        <tbody>
          {data.plants.map((p) => (
            <tr key={p.code}><td className="mono">{p.code}</td><td>{p.name}</td><td>{p.le}</td><td>{p.business_place}</td>
              <td>{p.function ? <>{p.function} <span className="muted small">{data.plantFunctions[p.function]}</span></> : <span className="muted">-</span>}</td></tr>
          ))}
        </tbody>
      </table>

      <h2>Segments</h2>
      <p className="muted small">
        Unit: {data.segments.filter((s) => s.kind === 'unit').map((s) => `${s.code} ${s.name}`).join(' · ') || '-'}<br />
        Product: {data.segments.filter((s) => s.kind === 'product').map((s) => `${s.code} ${s.name}`).join(' · ') || 'none yet'}
      </p>

      <h2>Profit centres</h2>
      <table className="grid">
        <thead><tr><th>Profit centre</th><th>Unit</th><th>Product</th><th>Plant</th><th>Legal entities</th><th className="num">Cost centres</th><th></th></tr></thead>
        <tbody>
          {data.profitCentres.map((p) => (
            <tr key={p.code} className={pc === p.code ? 'sel' : ''}>
              <td><a href="#/org" onClick={(e) => { e.preventDefault(); openPc(p.code) }} className="mono">{p.code}</a> <span className="muted small">{p.name}</span></td>
              <td>{p.unit_segment}</td><td>{p.product_segment || <span className="muted">-</span>}</td>
              <td className="mono">{p.plant || <span className="muted">group</span>}</td>
              <td>{p.legal_entities.join(', ')}</td><td className="num">{p.cost_centres}</td>
              <td>{canEdit && (p.legal_entities.length === 1
                ? <button className="btn small" onClick={() => generate(p.code)} disabled={!cat.templates.length}>Create from catalogue</button>
                : <span className="muted small">used in several LEs</span>)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {pc && (
        <div className="card">
          <h3>Cost centres of {pc}</h3>
          {!ccs ? <p className="muted">Loading…</p> : !ccs.length ? <p className="empty">None yet.</p> : (
            <table className="grid">
              <thead><tr><th>Cost centre</th><th>Name</th><th>Department</th><th>LE</th></tr></thead>
              <tbody>{ccs.map((c) => <tr key={c.code}><td className="mono">{c.code}</td><td>{c.name}</td><td>{c.dept_letter ? `${c.dept_letter} ${c.department}` : <span className="muted">-</span>}</td><td>{c.le}</td></tr>)}</tbody>
            </table>)}
        </div>
      )}

      <h2>Cost centre catalogue</h2>
      <p className="muted small">Templates are copied to a profit centre with “Create from catalogue”. Leave unit segments empty for a template that applies to every profit centre.</p>
      <table className="grid">
        <thead><tr><th>Code</th><th>Department</th><th>Name</th><th>Unit segments</th><th>Status</th></tr></thead>
        <tbody>
          {!cat.templates.length && <tr><td colSpan={5} className="empty">No templates yet.</td></tr>}
          {cat.templates.map((t) => (
            <tr key={t.letter + t.num}><td className="mono">{t.letter}{t.num}</td><td>{dept[t.letter]}</td><td>{t.name}</td>
              <td>{t.unit_segments?.join(', ') || <span className="muted">all</span>}</td><td>{t.active ? 'Active' : 'Inactive'}</td></tr>
          ))}
        </tbody>
      </table>
      {canEdit && (
        <form className="card head-form" onSubmit={saveTpl}>
          <label className="field"><span>Department</span>
            <select value={tpl.letter} onChange={(e) => setTpl({ ...tpl, letter: e.target.value })}>
              {cat.departments.map((d) => <option key={d.letter} value={d.letter}>{d.letter} · {d.name}</option>)}
            </select></label>
          <label className="field"><span>Number</span>
            <input className="mono" value={tpl.num} maxLength={2} placeholder="01" onChange={(e) => setTpl({ ...tpl, num: e.target.value.replace(/\D/g, '') })} /></label>
          <label className="field"><span>Name</span>
            <input value={tpl.name} onChange={(e) => setTpl({ ...tpl, name: e.target.value })} /></label>
          <label className="field"><span>Unit segments</span>
            <input value={tpl.unitSegments} placeholder="all" onChange={(e) => setTpl({ ...tpl, unitSegments: e.target.value })} /></label>
          <button className="btn primary" disabled={tpl.num.length !== 2 || tpl.name.length < 2}>Save template</button>
        </form>
      )}
    </section>
  )
}

/* ================================================================== material groups (OMSF) */
export function MaterialGroups({ ctx }) {
  const [scheme, setScheme] = useState(null)
  const [groups, setGroups] = useState(null)
  const [error, setError] = useState(null)
  const [note, setNote] = useState(null)
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [decoded, setDecoded] = useState(null)
  const [val, setVal] = useState({ position: 1, code: '', name: '' })
  const canEdit = ctx.can('master.manage')
  const load = () => Promise.all([api('/materials/code-schemes/MATGRP'), api('/materials/groups')])
    .then(([s, g]) => { setScheme(s); setGroups(g) }).catch(setError)
  useEffect(() => { load() }, [])
  const width = scheme ? scheme.dimensions.length * 2 : 8

  useEffect(() => {
    setDecoded(null)
    if (code.length !== width) return
    const t = setTimeout(() => api(`/materials/code-schemes/MATGRP/decode?code=${code}`)
      .then((d) => setDecoded({ ok: true, pairs: d })).catch((e) => setDecoded({ ok: false, error: e })), 250)
    return () => clearTimeout(t)
  }, [code, width])

  const saveGroup = async (e) => {
    e.preventDefault(); setError(null); setNote(null)
    try { const g = await api('/materials/groups', { method: 'POST', body: { code, name: name || undefined } }); setNote(`Material group ${g.code} created.`); setCode(''); setName(''); await load() }
    catch (err) { setError(err) }
  }
  const saveValue = async (e) => {
    e.preventDefault(); setError(null); setNote(null)
    try { await api('/materials/code-schemes/MATGRP/values', { method: 'POST', body: { position: Number(val.position), code: val.code, name: val.name } }); setNote(`Code ${val.code} added.`); setVal({ ...val, code: '', name: '' }); await load() }
    catch (err) { setError(err) }
  }
  const toggleValue = async (v) => {
    try { await api(`/materials/code-schemes/MATGRP/values/${v.code}`, { method: 'PUT', body: { active: !v.active } }); await load() } catch (e) { setError(e) }
  }
  const pairClass = (pos) => (pos % 2 === 1 ? 'numeric' : 'letter')
  const cleanPair = (pos, v) => (pairClass(pos) === 'numeric' ? v.replace(/\D/g, '') : v.toUpperCase().replace(/[^A-Z]/g, '')).slice(0, 2)

  if (!scheme || !groups) return <div><ErrorBox error={error} /><p className="muted">Loading…</p></div>
  return (
    <section>
      <div className="page-head"><h1>Material groups <small>OMSF</small></h1></div>
      <div className="alert">
        A material group code is {scheme.dimensions.length} pairs: {scheme.dimensions.map((d) => d.name.toLowerCase()).join(', ')}.
        Odd pairs are numeric (00-99), even pairs letters (AA-ZZ). Each pair belongs to one table only, so a pair such as
        “{scheme.dimensions[1]?.values[0]?.code || 'AB'}” always means the same thing wherever it appears.
      </div>
      <ErrorBox error={error} />
      {note && <div className="alert ok">{note}</div>}

      {canEdit && (
        <form className="card mg-form" onSubmit={saveGroup}>
          <div className="head-form">
            <label className="field"><span>Code</span>
              <input className="mono" value={code} maxLength={width} placeholder={'01AB52AA'.slice(0, width)}
                     onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, ''))} /></label>
            <label className="field grow"><span>Name (optional)</span>
              <input value={name} placeholder={decoded?.ok ? decoded.pairs.map((p) => p.pair_name).join(' / ') : 'built from the pairs'} onChange={(e) => setName(e.target.value)} /></label>
            <button className="btn primary" disabled={!decoded?.ok}>Create group</button>
          </div>
          <div className="pairs">
            {scheme.dimensions.map((d, i) => {
              const pair = code.slice(i * 2, i * 2 + 2)
              const hit = decoded?.ok ? decoded.pairs[i] : null
              return (
                <div key={d.position} className={`pair ${hit ? 'ok' : pair.length === 2 && decoded && !decoded.ok ? 'bad' : ''}`}>
                  <b className="mono">{pair.padEnd(2, '·')}</b><span>{d.name}</span><span className="muted small">{hit ? hit.pair_name : d.char_class}</span>
                </div>)
            })}
          </div>
          {decoded && !decoded.ok && <p className="bad-text small"><code>{decoded.error.code}</code> {decoded.error.message}</p>}
        </form>
      )}

      <h2>Material groups</h2>
      <table className="grid">
        <thead><tr><th>Code</th><th>Name</th>{scheme.dimensions.map((d) => <th key={d.position}>{d.name}</th>)}</tr></thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.code}><td className="mono">{g.code}</td><td>{g.name}</td>
              {scheme.dimensions.map((d, i) => {
                const p = g.code.slice(i * 2, i * 2 + 2)
                return <td key={d.position}><span className="mono">{p}</span> <span className="muted small">{d.values.find((v) => v.code === p)?.name}</span></td>
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Pair tables</h2>
      <div className="pair-tables">
        {scheme.dimensions.map((d) => (
          <div key={d.position} className="card">
            <h3>{d.position}. {d.name} <span className="muted small">{d.char_class}</span></h3>
            <table className="grid">
              <tbody>
                {!d.values.length && <tr><td className="empty">No codes yet.</td></tr>}
                {d.values.map((v) => (
                  <tr key={v.code} className={v.active ? '' : 'tint'}>
                    <td className="mono">{v.code}</td><td>{v.name}</td>
                    <td className="c">{canEdit
                      ? <button className="link small" onClick={() => toggleValue(v)}>{v.active ? 'Deactivate' : 'Activate'}</button>
                      : !v.active && <span className="muted small">inactive</span>}</td>
                  </tr>))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
      {canEdit && (
        <form className="card head-form" onSubmit={saveValue}>
          <label className="field"><span>Table</span>
            <select value={val.position} onChange={(e) => setVal({ position: Number(e.target.value), code: '', name: val.name })}>
              {scheme.dimensions.map((d) => <option key={d.position} value={d.position}>{d.position}. {d.name}</option>)}
            </select></label>
          <label className="field"><span>Code</span>
            <input className="mono" value={val.code} placeholder={pairClass(val.position) === 'numeric' ? '00' : 'AA'}
                   onChange={(e) => setVal({ ...val, code: cleanPair(val.position, e.target.value) })} /></label>
          <label className="field grow"><span>Name</span>
            <input value={val.name} onChange={(e) => setVal({ ...val, name: e.target.value })} /></label>
          <button className="btn primary" disabled={val.code.length !== 2 || !val.name}>Add code</button>
        </form>
      )}
    </section>
  )
}
