import { Fragment, useEffect, useState } from 'react'
import { setChangeReason, takeApproval, api } from './api'
import { ErrorBox } from './journals'
import { applyList, ListBar, SortTh, Empty } from './listtools'
import { SevIcon, SevText, Code, codeDefs } from './sev'
import { StatusReport } from './orgreport'
import { Governance } from './govern'

/* Organisation masters (OX18): group, legal entities, GSTINs, plants, segments, product groups,
   profit centres, cost centres and the cost centre catalogue. Add, edit, activate / deactivate, delete. */

const PLANT_FUNCTIONS = { ROF: 'Refinery', COF: 'Crushing / oil factory', PPL: 'Processing plant', PKG: 'Packaging', CNF: 'Carrying & forwarding', TRD: 'Trading', ISD: 'Input service distributor', HOF: 'Head office' }
const ENTITY_TYPES = { company: 'Company (CIN)', llp: 'LLP (LLPIN)', partnership: 'Partnership firm', proprietorship: 'Proprietorship', trust: 'Trust', society: 'Society', other: 'Other' }
const EMPTY_ADDR = { line1: '', line2: '', ward: '', taluka: '', district: '', city: '', stateCode: '', region: '', country: 'IN', pin: '' }
const TABS = [
  ['group', 'Group'], ['le', 'Legal entities'], ['bp', 'GSTINs'], ['plant', 'Plants'], ['seg', 'Segments'],
  ['pg', 'Product groups'], ['pc', 'Profit centres'], ['dept', 'Departments'], ['cc', 'Cost centres'], ['cat', 'Cost centre catalogue'], ['gaps', 'Status report'], ['gov', 'Governance'],
]
const TAB_HELP = {
  group: 'The group is the top of the structure: one implementation, one group currency. Its details print on group-level reports.',
  le: 'Each legal entity is a company (or LLP, firm, trust) with its own PAN, books and registrations. Its 2-character short code starts every plant code.',
  bp: 'One business place per GSTIN. Its address must be in the GSTIN\'s state. Several plants can work under one GSTIN.',
  plant: 'A plant is a physical site under one GSTIN: factory, depot, trading desk or head office. Code = two digits + LE short code.',
  seg: 'Segments state the types of business of this group (production, packaging, trading, admin ...). One capital letter each.',
  pg: 'Product groups state the product lines of business (edible oil, agri commodity ...), as set by the implementation in-charge.',
  pc: 'A profit centre is a line of business at a plant: plant + segment + product group (that is its code). A plant can run several; one of them is its primary profit centre.',
  cc: 'A cost centre is a catalogue entry (department letter + two digits, with its name and definition) allocated to a profit centre: code = profit centre + entry. Allocate them here or from a plant; change names in the catalogue.',
  dept: 'The group keeps one list of departments (functional areas, one letter each; the cost centre\'s two digits are the departments or cost centres within it) and decides which legal entities may use each.',
  cat: 'The master list of cost centres: for each department letter, its own numbered entries with a name and definition. Cost centres are allocated from these entries; a change here updates every allocation.',
  gov: 'Master-data governance: deletion requests and their approval, which record types need a second person for which action, and how long records are kept.',
  gaps: 'What is missing in the organisation masters. Every active profit centre needs at least one active cost centre, because expense and income lines are posted to a cost centre.',
}

// India Post circles: first two PIN digits -> states / UTs they can belong to (same table as the database check)
const PIN2 = {
  11: ['07'], 12: ['06'], 13: ['06'], 14: ['03'], 15: ['03'], 16: ['03', '04'], 17: ['02'], 18: ['01'], 19: ['01', '38'],
  20: ['09'], 21: ['09'], 22: ['09'], 23: ['09'], 24: ['09', '05'], 25: ['09'], 26: ['09', '05'], 27: ['09'], 28: ['09'],
  30: ['08'], 31: ['08'], 32: ['08'], 33: ['08'], 34: ['08'], 36: ['24'], 37: ['24'], 38: ['24'], 39: ['24', '26'],
  40: ['27', '30'], 41: ['27'], 42: ['27'], 43: ['27'], 44: ['27'], 45: ['23'], 46: ['23'], 47: ['23'], 48: ['23'], 49: ['22'],
  50: ['36', '37'], 51: ['37', '36'], 52: ['37', '34'], 53: ['37', '34'], 56: ['29'], 57: ['29'], 58: ['29'], 59: ['29'],
  60: ['33', '34'], 61: ['33'], 62: ['33'], 63: ['33'], 64: ['33'], 67: ['32'], 68: ['32', '31'], 69: ['32'],
  70: ['19'], 71: ['19'], 72: ['19'], 73: ['19', '11'], 74: ['19', '35'], 75: ['21'], 76: ['21'], 77: ['21'], 78: ['18'],
  79: ['12', '17', '14', '15', '13', '16'], 80: ['10', '20'], 81: ['10', '20'], 82: ['10', '20'], 83: ['10', '20'], 84: ['10', '20'], 85: ['10', '20'],
}
const pinStates = (pin) => (/^[1-9][0-9]{5}$/.test(pin || '') ? PIN2[pin.slice(0, 2)] || [] : null)
const autoPlantName = (fn, city) => [fn, (city || '').trim()].filter(Boolean).join('-')

const fmtAddr = (a) => (!a ? '' : [a.line1, a.line2, a.ward, a.taluka && `Taluka ${a.taluka}`, a.district && `Dist. ${a.district}`, a.city, a.region, a.pin, a.country !== 'IN' ? a.country : null].filter(Boolean).join(', '))
const blankToNull = (v) => (v === '' || v === undefined ? null : v)
const addrBody = (a) => (!a || !a.line1 ? null : Object.fromEntries(Object.entries(a).map(([k, v]) => [k, k === 'country' ? (v || 'IN') : blankToNull(v)])))

/* ---------------------------------------------------------------- small building blocks */
function Field({ label, children, wide, hint }) {
  return <label className={`field${wide ? ' wide' : ''}`}><span>{label}</span>{children}{hint && <small className="muted">{hint}</small>}</label>
}

function AddressFields({ value, onChange, states, title, lockedState, lockNote }) {
  const v = value || EMPTY_ADDR
  const india = (v.country || 'IN') === 'IN'
  const set = (k) => (e) => onChange({ ...v, [k]: e.target.value })
  // the GSTIN decides the state; keep it in step
  useEffect(() => { if (india && lockedState && v.stateCode !== lockedState) onChange({ ...v, stateCode: lockedState }) }, [lockedState, india]) // eslint-disable-line react-hooks/exhaustive-deps
  const setPin = (e) => {
    const pin = e.target.value.replace(india ? /\D/g : /[^0-9A-Za-z -]/g, '').slice(0, india ? 6 : 10)
    const ok = india ? pinStates(pin) : null
    onChange({ ...v, pin, ...(india && !lockedState && !v.stateCode && ok?.length === 1 ? { stateCode: ok[0] } : {}) })
  }
  const ok = india ? pinStates(v.pin) : null
  const stName = (c) => states.find((s) => s.code === c)?.name || c
  const pinMsg = !india || !v.pin ? null
    : ok === null ? (v.pin.length === 6 ? 'not a valid PIN code' : null)
    : !ok.length ? 'not a valid Indian PIN code'
    : v.stateCode && !ok.includes(v.stateCode) ? `this PIN belongs to ${ok.map(stName).join(' / ')}, not ${stName(v.stateCode)}` : null
  return (
    <fieldset className="addr">
      <legend>{title}</legend>
      <div className="form-grid">
        <Field label="Address line 1" wide><input value={v.line1} onChange={set('line1')} /></Field>
        <Field label="Address line 2" wide><input value={v.line2 || ''} onChange={set('line2')} /></Field>
        <Field label="Ward"><input value={v.ward || ''} onChange={set('ward')} /></Field>
        <Field label="Taluka / tehsil"><input value={v.taluka || ''} onChange={set('taluka')} /></Field>
        <Field label="District"><input value={v.district || ''} onChange={set('district')} /></Field>
        <Field label="City / town"><input value={v.city || ''} onChange={set('city')} /></Field>
        <Field label="Country"><input className="mono" maxLength={2} disabled={!!lockedState} value={v.country || 'IN'} onChange={(e) => onChange({ ...v, country: e.target.value.toUpperCase() })} /></Field>
        {india
          ? <Field label="State" hint={lockedState ? (lockNote || 'set by the GSTIN') : null}>
              <select value={v.stateCode || ''} disabled={!!lockedState} onChange={set('stateCode')}><option value="">Choose…</option>{states.map((s) => <option key={s.code} value={s.code}>{s.code} · {s.name}</option>)}</select></Field>
          : <Field label="State / province"><input value={v.region || ''} onChange={set('region')} /></Field>}
        <label className="field"><span>{india ? 'PIN code' : 'Postal code'}</span>
          <input className={`mono${pinMsg ? ' invalid' : ''}`} inputMode={india ? 'numeric' : 'text'} maxLength={india ? 6 : 10} value={v.pin || ''} onChange={setPin} />
          {pinMsg && <small className="bad-text">{pinMsg}</small>}
        </label>
      </div>
    </fieldset>
  )
}

function RowActions({ canEdit, active, onEdit, onToggle, onDelete, deleteNote, extra, onHistory }) {
  // Delete opens the impact panel (what blocks it, what goes with it) and raises a deletion request for approval
  return (
    <span className="row-actions">
      {canEdit && extra}
      {canEdit && onEdit && <button className="link small" onClick={onEdit}>Edit</button>}
      {canEdit && onToggle && <button className="link small" onClick={onToggle}>{active ? 'Deactivate' : 'Activate'}</button>}
      {canEdit && onDelete && <button className="link small" title={deleteNote || 'Shows what depends on it, then asks the ERP Controller to approve'} onClick={onDelete}>Delete</button>}
      {onHistory && <button className="link small" title="Who changed what, when" onClick={onHistory}>History</button>}
    </span>)
}

// nn cc s p d xx -> plant number, LE short code, segment, product group, department letter, number
function CcCode({ code, d, cat }) {
  const parts = [
    [code.slice(0, 2), 'plant number', d.plants.find((p) => p.code === code.slice(0, 4))?.name],
    [code.slice(2, 4), 'legal entity', d.legalEntities.find((e) => e.short_code === code.slice(2, 4))?.name],
    [code.slice(4, 5), 'segment', d.segments.find((x) => x.kind === 'unit' && x.code === code.slice(4, 5))?.name],
    [code.slice(5, 6), 'product group', d.segments.find((x) => x.kind === 'product' && x.code === code.slice(5, 6))?.name],
    [code.slice(6), 'department + number', `${cat.departments.find((x) => x.letter === code.slice(6, 7))?.name || ''}${cat.templates.find((t) => t.letter + t.num === code.slice(6)) ? ' · ' + cat.templates.find((t) => t.letter + t.num === code.slice(6)).name : ''}`],
  ]
  return <span className="cc-code">{parts.map(([v, what, name], i) => <span key={i} className={`seg s${i}`} title={`${what}: ${name || '?'}`}>{v}</span>)}</span>
}

const LE_COLS = { code: (e) => e.code, short: (e) => e.short_code, type: (e) => e.entity_type, reg: (e) => e.registration_no, pan: (e) => e.pan, active: (e) => (e.active ? 0 : 1) }
const LE_TEXT = (e) => [e.code, e.name, e.short_code, e.pan, e.tan, e.registration_no, ENTITY_TYPES[e.entity_type], e.contact_name, fmtAddr(e.reg_address)].join(' ')
const BP_COLS = { code: (b) => b.code, le: (b) => b.le, gstin: (b) => b.gstin, state: (b) => b.state_code, active: (b) => (b.active ? 0 : 1) }
const PLANT_COLS = { code: (p) => p.code, name: (p) => p.name, le: (p) => p.le, bp: (p) => p.business_place, fn: (p) => p.function, pc: (p) => p.profit_centre,
  city: (p) => p.address?.city, active: (p) => (p.active ? 0 : 1), __gap: (p) => p.active && (!p.profit_centre || !p.departments?.length) }
const SEG_COLS = { code: (x) => x.code, name: (x) => x.name, pcs: (x) => Number(x.profit_centres), active: (x) => (x.active ? 0 : 1) }
const PC_COLS = { code: (p) => p.code, plant: (p) => p.plant, seg: (p) => p.segment, pg: (p) => p.product_group, le: (p) => p.le, ccs: (p) => Number(p.cost_centres), active: (p) => (p.active ? 0 : 1) }
const CC_COLS = { code: (c) => c.code, name: (c) => c.name, dept: (c) => c.dept_letter, pc: (c) => c.profit_centre, active: (c) => (c.active ? 0 : 1) }
const TPL_COLS = { code: (t) => t.letter + t.num, dept: (t) => t.letter, name: (t) => t.name, active: (t) => (t.active ? 0 : 1) }

const Status = ({ active }) => <span className={`status ${active ? 'on' : 'off'}`}>{active ? 'Active' : 'Inactive'}</span>

const RENEW = { none: 'Does not repeat', monthly: 'Repeats monthly', quarterly: 'Repeats quarterly', yearly: 'Repeats yearly' }
function ValidityFields({ F, setF }) {
  return (<>
    <Field label="Valid from"><input type="date" value={F.validFrom || ''} onChange={(e) => setF({ validFrom: e.target.value })} /></Field>
    <Field label="Valid to" hint="empty = open-ended"><input type="date" value={F.validTo || ''} onChange={(e) => setF({ validTo: e.target.value, renew: e.target.value ? F.renew : 'none' })} /></Field>
    <Field label="Roll-over"><select value={F.renew || 'none'} disabled={!F.validTo} onChange={(e) => setF({ renew: e.target.value })}>
      {Object.entries(RENEW).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
  </>)
}
const validityText = (x) => (x.valid_to ? `${x.valid_from > '2000-04-01' ? `${x.valid_from} – ` : 'until '}${x.valid_to}${x.renew !== 'none' ? ` · ${RENEW[x.renew].toLowerCase()}` : ''}`
  : x.valid_from > '2000-04-01' ? `from ${x.valid_from}` : 'open-ended')

function Panel({ title, onCancel, onSave, children, busy, saveLabel = 'Save', reason, setReason, pendingReq }) {
  return (
    <form className="card edit-panel" onSubmit={(e) => { e.preventDefault(); onSave() }}>
      <div className="row-between"><h3>{title}</h3><button type="button" className="link" onClick={onCancel}>Close</button></div>
      {pendingReq && <p className="small"><SevText sev="warning" tip={`Raised by ${pendingReq.requested_by}: ${pendingReq.reason}`}>Request {pendingReq.no} is waiting for approval: {pendingReq.fields}.</SevText>
        {pendingReq.mine ? ' Changing those fields again amends your request.' : ' Those fields cannot be changed until it is decided.'}</p>}
      {children}
      {setReason && (
        <label className="field wide reason-field"><span>Reason for the change <span className="muted small">(needed where a sensitive field changes and a second person approves)</span></span>
          <input type="text" aria-label="Reason for the change" value={reason || ''} onChange={(e) => setReason(e.target.value)} /></label>)}
      <div className="actions"><button className="btn primary" disabled={busy}>{saveLabel}</button><button type="button" className="btn" onClick={onCancel}>Cancel</button></div>
    </form>
  )
}

const approvalNote = (ap, ok) => {
  const edits = ap.filter((a) => a.action === 'edit'), status = ap.filter((a) => a.action !== 'edit')
  return [
    edits.length ? `${ok ? `${ok.replace(/\.$/, '')}, except: ` : ''}changes to ${edits.map((a) => a.fields).join('; ')} are waiting for approval by the ERP Controller (request ${edits.map((a) => a.no).join(', ')}); the current values stay until then.` : '',
    ...status.map((a) => `${a.action === 'deactivate' ? 'Deactivation' : 'Activation'} needs approval: request ${a.no} is waiting for the ERP Controller.`),
  ].filter(Boolean).join(' ')
}

/* ---------------------------------------------------------------- the screen */
export function OrgMasters({ ctx }) {
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.hash.split('?')[1] || '').get('tab') || 'le')
  const [d, setD] = useState(null)
  const [states, setStates] = useState([])
  const [cat, setCat] = useState(null)
  const [error, setError] = useState(null)
  const [note, setNote] = useState(null)
  const [edit, setEdit] = useState(null)        // { kind, mode: 'add'|'edit', key, form }
  const [open, setOpen] = useState(null)        // expanded LE
  const [busy, setBusy] = useState(false)
  const [gaps, setGaps] = useState(null)        // status report: { coverage, gaps }
  const [lists, setLists] = useState({})        // per tab: { q, status, sort: [key, dir] }
  const [gov, setGov] = useState(null)          // governance: { requests, policies, retention }
  const [hist, setHist] = useState(null)        // change history panel: { object, code, rows }
  const L = (t) => ({ st: lists[t] || {}, set: (patch) => setLists((x) => ({ ...x, [t]: { ...(x[t] || {}), ...patch } })) })
  const canEdit = ctx.can('master.manage')

  const load = () => Promise.all([api('/org/details'), api('/org/cc-catalogue'), api('/org/gaps'), api('/mdm/requests'), api('/mdm/policies'), api('/mdm/retention'), api('/mdm/policy-changes'), api('/mdm/fields'), api('/mdm/serial-gaps')])
    .then(([x, c, g, rq, pol, ret, chg, fl, sg]) => { setD(x); setCat(c); setGaps(g); setGov({ requests: rq, policies: pol, retention: ret, changes: chg, fields: fl, serialGaps: sg }) }).catch(setError)
  useEffect(() => { load(); api('/org/states').then(setStates).catch(setError) }, [])
  let pending = null
  const setPendingNote = (t) => { pending = t }
  const run = async (fn, ok) => {
    setBusy(true); setError(null); setNote(null)
    takeApproval()
    try {
      await fn()
      const ap = takeApproval()
      await load()
      setNote(ap ? approvalNote(ap, ok || pending) : (ok || pending)); setEdit(null)
    } catch (e) { setError(e) } finally { setBusy(false); setChangeReason('') }
  }
  /* Standing rule: nothing is deleted or switched off while child entries depend on it. Every delete, and every
     deactivation that takes children with it, first shows what it touches. */
  const [confirm, setConfirm] = useState(null)      // { action, label, code, rows, go }
  const EDIT_TYPE = { le: 'legal_entity', bp: 'business_place', plant: 'plant', seg: 'segment', pg: 'product_group', pc: 'profit_centre', ccv: 'cost_centre', dept: 'department', tpl: 'catalogue_entry' }
  const IMPACT_OBJ = { 'legal-entities': 'legal_entity', 'business-places': 'business_place', plants: 'plant', 'profit-centres': 'profit_centre',
    'cost-centres': 'cost_centre', 'segments-unit': 'segment', 'segments-product': 'product_group', departments: 'department' }
  const objOfPath = (path) => { const p = path.split('/'); return p[2] === 'segments' ? `segments-${p[3]}` : p[2] }
  const toggle = async (object, code, active) => {
    const flip = (withChildren) => run(() => api(`/org/${object}/${encodeURIComponent(code)}/active`, { method: 'POST', body: { active: !active, withChildren } }),
      `${code} ${active ? 'deactivated' : 'activated'}.`)
    const act = active ? 'deactivate' : 'activate'
    const p = gov.policies.policies.find((x) => x.record_type === IMPACT_OBJ[object] && x.action === act)
    const second = p && p.allowed && p.authority === 'second_person'          // needs a reason and goes for approval
    const go = (reason, withChildren) => { setChangeReason(second ? reason : ''); setConfirm(null); flip(withChildren) }
    if ((!active || !IMPACT_OBJ[object]) && !second) return flip()
    setError(null); setNote(null)
    try {
      const rows = active && IMPACT_OBJ[object] ? await api(`/org/impact/${IMPACT_OBJ[object]}/${encodeURIComponent(code)}?action=deactivate`) : []
      if (!rows.length && !second) return flip()
      setEdit(null); setConfirm({ action: act, code, rows, second, reason: '', go: (reason) => go(reason, rows.length > 0) })
    } catch (e) { setError(e) }
  }
  const remove = (path, code) => removeType(IMPACT_OBJ[objOfPath(path)], code)
  const removeType = async (recordType, code) => {
    setError(null); setNote(null)
    try {
      const rows = await api(`/org/impact/${recordType}/${encodeURIComponent(code)}?action=delete`)
      setEdit(null); setHist(null)
      setConfirm({ action: 'delete', code, rows, reason: '', go: (reason) => run(async () => {
        const r = await api('/mdm/requests', { method: 'POST', body: { recordType, code, action: 'delete', reason } })
        setConfirm(null)
        setPendingNote(`Deletion request ${r.no} for ${code} raised. It goes ahead once the ERP Controller approves it (Governance tab).`)
      }, null) })
    } catch (e) { setError(e) }
  }
  const showHistory = async (object, code) => {
    setError(null)
    try { const rows = await api(`/mdm/history/${object}/${encodeURIComponent(code)}`); setEdit(null); setConfirm(null); setHist({ object, code, rows }) } catch (e) { setError(e) }
  }
  const F = edit?.form || {}
  const setF = (patch) => setEdit({ ...edit, form: { ...edit.form, ...patch } })
  const inp = (k, extra = {}) => ({ value: F[k] ?? '', onChange: (e) => setF({ [k]: extra.upper ? e.target.value.toUpperCase() : e.target.value }), ...(extra.props || {}) })

  if (!d || !cat || !gaps || !gov) return <div><ErrorBox error={error} /><p className="muted">Loading…</p></div>
  const def = codeDefs(d, cat)          // definitions for codes shown on their own ("?" on hover)
  const units = d.segments.filter((s) => s.kind === 'unit')
  const products = d.segments.filter((s) => s.kind === 'product')

  /* ------------------------------------------------ save handlers per object */
  const save = () => {
    const { kind, mode, key } = edit
    setChangeReason(mode === 'edit' || kind === 'ccv' ? F.__reason : '')
    if (kind === 'group') return run(() => api('/org/group', { method: 'PUT', body: { name: F.name, description: blankToNull(F.description), website: blankToNull(F.website), contactName: blankToNull(F.contactName), contactEmail: blankToNull(F.contactEmail), contactPhone: blankToNull(F.contactPhone), address: addrBody(F.address) } }), 'Group details saved.')
    if (kind === 'le') {
      const body = { shortCode: F.shortCode, name: F.name, pan: F.pan, entityType: F.entityType, registrationNo: blankToNull(F.registrationNo), tan: blankToNull(F.tan),
        incorporationDate: blankToNull(F.incorporationDate), regAddress: addrBody(F.regAddress), corpAddress: F.corpSame ? null : addrBody(F.corpAddress),
        contactName: blankToNull(F.contactName), contactDesignation: blankToNull(F.contactDesignation), contactEmail: blankToNull(F.contactEmail), contactPhone: blankToNull(F.contactPhone),
        website: blankToNull(F.website), jvThresholdInr: F.jvThresholdInr === '' ? undefined : Number(F.jvThresholdInr), cutoverDate: blankToNull(F.cutoverDate) }
      return mode === 'add'
        ? run(() => api('/org/legal-entities', { method: 'POST', body: { code: F.code, ...body } }), `Legal entity ${F.code} created with this year's periods (closed until opened in OB52). Assign roles in SU01.`)
        : run(() => api(`/org/legal-entities/${key}`, { method: 'PUT', body }), `${key} saved.`)
    }
    if (kind === 'bp') {
      const body = { name: F.name, sapCode: blankToNull(F.sapCode), tdsSection: blankToNull(F.tdsSection), address: addrBody(F.address) }
      return mode === 'add'
        ? run(() => api('/org/business-places', { method: 'POST', body: { code: F.code, le: F.le, gstin: F.gstin, ...body } }), `GSTIN ${F.code} added.`)
        : run(() => api(`/org/business-places/${key}`, { method: 'PUT', body }), `${key} saved.`)
    }
    if (kind === 'plant') {
      const body = { name: F.name, function: blankToNull(F.function), address: addrBody(F.address), contactName: blankToNull(F.contactName), contactPhone: blankToNull(F.contactPhone),
        segment: blankToNull(F.segment), productGroup: blankToNull(F.productGroup), departments: F.departments || [], pcDescription: blankToNull(F.pcDescription) }
      const code = `${F.number}${d.legalEntities.find((e) => e.code === F.le)?.short_code || ''}`
      const pcNote = (r) => (r.profitCentre ? ` Profit centre ${r.profitCentre}.` : ' It has no profit centre yet.')
      return mode === 'add'
        ? run(async () => { const r = await api('/org/plants', { method: 'POST', body: { number: F.number, le: F.le, businessPlace: F.businessPlace, ...body } }); setPendingNote(`Plant ${code} added.${pcNote(r)}`) }, null)
        : run(async () => { const r = await api(`/org/plants/${key}`, { method: 'PUT', body }); setPendingNote(`${key} saved.${pcNote(r)}`) }, null)
    }
    if (kind === 'seg' || kind === 'pg') {
      const k = kind === 'seg' ? 'unit' : 'product'
      const body = { name: F.name, description: blankToNull(F.description) }
      return mode === 'add'
        ? run(() => api(`/org/segments/${k}`, { method: 'POST', body: { code: F.code, ...body } }), `${F.code} added.`)
        : run(() => api(`/org/segments/${k}/${key}`, { method: 'PUT', body }), `${key} saved.`)
    }
    if (kind === 'pc') {
      const body = { segment: F.segment, productGroup: F.productGroup, name: F.name, description: F.description,
        validFrom: F.validFrom || undefined, validTo: F.validTo || null, renew: F.renew || 'none' }
      return mode === 'add'
        ? run(() => api('/org/profit-centres', { method: 'POST', body: { plant: F.plant, ...body } }), `Profit centre ${F.plant}${F.segment}${F.productGroup} added.`)
        : run(() => api(`/org/profit-centres/${key}`, { method: 'PUT', body }), 'Profit centre saved.')
    }
    if (kind === 'ccv') {
      return run(() => api(`/org/cost-centres/${key}/validity`, { method: 'PUT', body: { validFrom: F.validFrom || undefined, validTo: F.validTo || null, renew: F.renew || 'none' } }),
        `${key} validity saved.`)
    }
    if (kind === 'cc') {
      return run(async () => {
        const r = await api('/org/cost-centres', { method: 'POST', body: { profitCentre: F.profitCentre, entries: F.pick } })
        setPendingNote(`${r.allocated} cost centre${r.allocated === 1 ? '' : 's'} allocated to ${F.profitCentre}: ${r.codes.join(', ')}.`)
      }, null)
    }
    if (kind === 'dept') {
      const body = { name: F.name, description: blankToNull(F.description) }
      return mode === 'add'
        ? run(() => api('/org/departments', { method: 'POST', body: { letter: F.letter, ...body } }), `Department ${F.letter} added. Give it to the legal entities that need it.`)
        : run(() => api(`/org/departments/${key}`, { method: 'PUT', body }), `Department ${key} saved.`)
    }
    if (kind === 'sug') {
      const r = edit.data
      return run(async () => {
        const out = await api(`/org/profit-centres/${r.profitCentre}/cost-centres/generate`, { method: 'POST', body: { templates: F.pick } })
        setPendingNote(`${out.created} cost centres created for plant ${key} (${r.profitCentre}).`)
      }, null)
    }
    if (kind === 'tpl') {
      const unitSegments = (F.unitSegments || '').trim() ? F.unitSegments.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean) : null
      return run(() => api('/org/cc-catalogue/templates', { method: 'POST', body: { letter: F.letter, num: F.num, name: F.name, description: blankToNull(F.description), unitSegments, plantFunctions: F.plantFunctions?.length ? F.plantFunctions : null, active: F.active ?? true, plants: F.plants || [] } }), `Catalogue entry ${F.letter}${F.num} saved.`)
    }
  }
  const openSuggestions = (plant, pc) => {
    setError(null); setNote(null)
    api(`/org/plants/${plant}/cost-centre-suggestions${pc ? `?pc=${encodeURIComponent(pc)}` : ''}`).then((r) => setEdit({ kind: 'sug', mode: 'edit', key: plant, data: r,
      form: { pick: r.suggestions.filter((x) => !x.already).map((x) => x.template) } })).catch(setError)
  }
  const generate = (pc) => run(async () => {
    const r = await api(`/org/profit-centres/${encodeURIComponent(pc)}/cost-centres/generate`, { method: 'POST', body: {} })
    setPendingNote(r.created ? `${r.created} cost centres created for ${pc}.` : `${pc} already has every catalogue cost centre.`)
  }, null)

  /* ------------------------------------------------ edit panel contents */
  const panel = edit && (() => {
    const isAdd = edit.mode === 'add'
    const titles = { group: 'Group details', le: isAdd ? 'New legal entity' : `Legal entity ${edit.key}`, bp: isAdd ? 'New GSTIN' : `GSTIN ${edit.key}`,
      plant: isAdd ? 'New plant' : `Plant ${edit.key}`, seg: isAdd ? 'New segment' : `Segment ${edit.key}`, pg: isAdd ? 'New product group' : `Product group ${edit.key}`,
      dept: isAdd ? 'New department' : `Department ${edit.key}`, pc: isAdd ? 'New profit centre' : `Profit centre ${edit.key}`, cc: 'Allocate cost centres from the catalogue', ccv: `Validity of ${edit.key}`, sug: `Suggested cost centres for plant ${edit.key}`, tpl: isAdd ? 'New catalogue entry' : `Catalogue entry ${edit.key}` }
    const shortOf = (le) => d.legalEntities.find((e) => e.code === le)?.short_code || ''
    return (
      <Panel title={titles[edit.kind]} onCancel={() => setEdit(null)} onSave={save} busy={busy || ((edit.kind === 'sug' || edit.kind === 'cc') && !F.pick?.length)}
             reason={F.__reason} setReason={(edit.mode === 'edit' && !['sug', 'cc', 'group'].includes(edit.kind)) || edit.kind === 'ccv' ? (v) => setF({ __reason: v }) : null}
             pendingReq={edit.key ? gov.requests.find((r) => r.status === 'pending' && r.action === 'edit' && r.record_code === edit.key && r.record_type === EDIT_TYPE[edit.kind]) : null}
             saveLabel={edit.kind === 'sug' ? `Create selected (${F.pick?.length || 0})` : edit.kind === 'cc' ? `Allocate selected (${F.pick?.length || 0})` : 'Save'}>
        {edit.kind === 'group' && (<>
          <div className="form-grid">
            <Field label="Group code"><input value={F.code} disabled /></Field>
            <Field label="Group currency"><input value={F.currency} disabled /></Field>
            <Field label="Group name" wide><input {...inp('name')} /></Field>
            <Field label="Description" wide><textarea rows={2} {...inp('description')} /></Field>
            <Field label="Contact person"><input {...inp('contactName')} /></Field>
            <Field label="Contact e-mail"><input {...inp('contactEmail')} /></Field>
            <Field label="Contact phone"><input {...inp('contactPhone')} /></Field>
            <Field label="Website"><input {...inp('website')} /></Field>
          </div>
          <AddressFields title="Group office address" value={F.address} states={states} onChange={(a) => setF({ address: a })} />
        </>)}
        {edit.kind === 'le' && (<>
          <div className="form-grid">
            <Field label="Code" hint="2-8 letters or digits; fixed"><input className="mono" disabled={!isAdd} {...inp('code', { upper: true })} /></Field>
            <Field label="Short code" hint="2 characters; starts every plant code"><input className="mono" maxLength={2} {...inp('shortCode', { upper: true })} /></Field>
            <Field label="Legal name" wide><input {...inp('name')} /></Field>
            <Field label="Constitution"><select {...inp('entityType')}>{Object.entries(ENTITY_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label={F.entityType === 'company' ? 'CIN' : F.entityType === 'llp' ? 'LLPIN' : 'Registration no.'}><input className="mono" {...inp('registrationNo', { upper: true })} /></Field>
            <Field label="PAN"><input className="mono" maxLength={10} {...inp('pan', { upper: true })} /></Field>
            <Field label="TAN"><input className="mono" maxLength={10} {...inp('tan', { upper: true })} /></Field>
            <Field label="Date of incorporation"><input type="date" {...inp('incorporationDate')} /></Field>
            <Field label="Website"><input {...inp('website')} /></Field>
            <Field label="Contact person"><input {...inp('contactName')} /></Field>
            <Field label="Designation"><input {...inp('contactDesignation')} /></Field>
            <Field label="Contact e-mail"><input {...inp('contactEmail')} /></Field>
            <Field label="Contact phone"><input {...inp('contactPhone')} /></Field>
            <Field label="Journal approval limit (INR)"><input type="number" min="0" {...inp('jvThresholdInr')} /></Field>
            <Field label="Cut-over date"><input type="date" {...inp('cutoverDate')} /></Field>
          </div>
          <AddressFields title="Registered office" value={F.regAddress} states={states} onChange={(a) => setF({ regAddress: a })} />
          <label className="field check"><input type="checkbox" checked={!!F.corpSame} onChange={(e) => setF({ corpSame: e.target.checked })} /><span>Corporate office same as registered office</span></label>
          {!F.corpSame && <AddressFields title="Corporate office" value={F.corpAddress} states={states} onChange={(a) => setF({ corpAddress: a })} />}
        </>)}
        {edit.kind === 'bp' && (<>
          <div className="form-grid">
            <Field label="Legal entity"><select disabled={!isAdd} {...inp('le')}><option value="">Choose…</option>{d.legalEntities.map((e) => <option key={e.code} value={e.code}>{e.code} · {e.name}</option>)}</select></Field>
            <Field label="Code"><input className="mono" disabled={!isAdd} {...inp('code', { upper: true })} /></Field>
            <Field label="GSTIN" hint="state code + LE PAN + entity + Z + check"><input className="mono" maxLength={15} disabled={!isAdd} {...inp('gstin', { upper: true })} /></Field>
            <Field label="Name"><input {...inp('name')} /></Field>
            <Field label="SAP-style code"><input className="mono" maxLength={4} {...inp('sapCode', { upper: true })} /></Field>
            <Field label="TDS section code"><input className="mono" maxLength={4} {...inp('tdsSection', { upper: true })} /></Field>
          </div>
          <AddressFields title="Registered address of this GSTIN" value={F.address} states={states} onChange={(a) => setF({ address: a })}
                         lockedState={/^[0-9]{2}/.test(F.gstin || '') ? F.gstin.slice(0, 2) : null} lockNote="first two digits of the GSTIN" />
        </>)}
        {edit.kind === 'plant' && (() => {
          const short = shortOf(F.le)
          const gstState = d.businessPlaces.find((b) => b.code === F.businessPlace)?.state_code
          const setFn = (fn) => {
            setF({ function: fn, ...(F.nameTouched ? {} : { name: autoPlantName(fn, F.address?.city) }) })
            if (isAdd && fn && !F.deptTouched) api(`/org/default-departments/${fn}${F.le ? `?le=${F.le}` : ''}`).then((ds) => setEdit((cur) => cur && cur.kind === 'plant' && !cur.form.deptTouched ? { ...cur, form: { ...cur.form, departments: ds } } : cur)).catch(() => {})
          }
          const toggleDept = (l, on) => setF({ deptTouched: true, departments: on ? [...(F.departments || []), l].sort() : (F.departments || []).filter((x) => x !== l) })
          const setAddr = (a) => setF({ address: a, ...(F.nameTouched ? {} : { name: autoPlantName(F.function, a.city) }) })
          const pcCode = F.segment && F.productGroup ? `${isAdd ? `${F.number || '··'}${short || '··'}` : edit.key}${F.segment}${F.productGroup}` : null
          const curPc = !isAdd && d.profitCentres.find((p) => p.plant === edit.key && p.is_primary)
          return (<>
            <div className="form-grid">
              <Field label="Legal entity"><select disabled={!isAdd} value={F.le} onChange={(e) => setF({ le: e.target.value, businessPlace: '' })}><option value="">Choose…</option>{d.legalEntities.filter((e) => e.active).map((e) => <option key={e.code} value={e.code}>{e.code} · {e.name}</option>)}</select></Field>
              <Field label="GSTIN"><select disabled={!isAdd || !F.le} {...inp('businessPlace')}><option value="">Choose…</option>{d.businessPlaces.filter((b) => b.le === F.le && b.active).map((b) => <option key={b.code} value={b.code}>{b.code} · {b.gstin}</option>)}</select></Field>
              {isAdd
                ? <label className="field"><span>Plant number</span>
                    <div className="code-input"><input className="mono" inputMode="numeric" maxLength={2} placeholder="01" value={F.number} onChange={(e) => setF({ number: e.target.value.replace(/\D/g, '').slice(0, 2) })} />
                      <span className="mono suffix">{short || '··'}</span></div>
                    <small className="muted">two digits; the short code of {F.le || 'the legal entity'} is added → <b className="mono">{(F.number || '··') + (short || '··')}</b></small></label>
                : <Field label="Plant code"><input className="mono" disabled value={edit.key} /></Field>}
              <Field label="Function (required)"><select value={F.function} onChange={(e) => setFn(e.target.value)}><option value="">Choose…</option>{Object.entries(PLANT_FUNCTIONS).map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}</select></Field>
              <label className="field wide"><span>Name</span>
                <input value={F.name} onChange={(e) => setF({ name: e.target.value, nameTouched: true })} />
                <small className="muted">{F.nameTouched ? <>typed by hand · <button type="button" className="link small" onClick={() => setF({ nameTouched: false, name: autoPlantName(F.function, F.address?.city) })}>use function-city</button></> : 'built from function and city'}</small></label>
              <Field label="Contact person"><input {...inp('contactName')} /></Field>
              <Field label="Contact phone"><input {...inp('contactPhone')} /></Field>
            </div>
            <AddressFields title="Plant address" value={F.address} states={states} onChange={setAddr} lockedState={gstState} lockNote="the GSTIN's state" />
            <fieldset className="addr">
              <legend>Departments at this plant</legend>
              <p className="muted small" style={{ margin: '0 0 6px' }}>Suggested cost centres come from these departments. {isAdd ? 'Pre-filled from the function; adjust as needed.' : ''}</p>
              <div className="checks">{d.departments.filter((x) => (x.active && x.legal_entities.includes(F.le)) || (F.departments || []).includes(x.letter)).map((x) => (
                <label key={x.letter} className="check-item" title={x.description || ''}><input type="checkbox" checked={(F.departments || []).includes(x.letter)} onChange={(e) => toggleDept(x.letter, e.target.checked)} /> <b className="mono">{x.letter}</b> {x.name}</label>))}
                {!F.le && <span className="muted small">choose the legal entity first</span>}</div>
            </fieldset>
            <fieldset className="addr">
              <legend>Primary profit centre (the plant's main line of business)</legend>
              <p className="muted small">A plant can run several lines of business: add the others as profit centres on the Profit centres tab. The primary one carries plant-wide items.
                {edit.mode === 'edit' && (d.plants.find((p) => p.code === edit.key)?.profit_centres?.length > 1) && <> This plant has: <span className="mono">{d.plants.find((p) => p.code === edit.key).profit_centres.join(', ')}</span>.</>}</p>
              <div className="form-grid">
                <Field label="Segment (type of business)"><select {...inp('segment')}><option value="">Choose…</option>{units.filter((x) => x.active || x.code === F.segment).map((x) => <option key={x.code} value={x.code}>{x.code} · {x.name}</option>)}</select></Field>
                <Field label="Product group (product line)"><select {...inp('productGroup')}><option value="">Choose…</option>{products.filter((x) => x.active || x.code === F.productGroup).map((x) => <option key={x.code} value={x.code}>{x.code} · {x.name}</option>)}</select></Field>
                {(F.segment && F.productGroup) && <Field label="Definition of this profit centre (required)" wide><textarea rows={2} required minLength={3} {...inp('pcDescription')} /></Field>}
                <div className="field wide"><span>Profit centre</span>
                  <div className="muted small">{pcCode ? <><b className="mono">{pcCode}</b>{curPc && curPc.code !== pcCode ? ` (now ${curPc.code}; changes only while it has no cost centres)` : ''}</> : curPc ? <b className="mono">{curPc.code}</b> : 'choose both to create it with the plant (or leave empty and add it later)'}</div></div>
              </div>
            </fieldset>
          </>)
        })()}
        {(edit.kind === 'seg' || edit.kind === 'pg') && (
          <div className="form-grid">
            <Field label="Letter"><input className="mono" maxLength={1} disabled={!isAdd} {...inp('code', { upper: true })} /></Field>
            <Field label="Name"><input {...inp('name')} /></Field>
            <Field label={edit.kind === 'seg' ? 'Definition: type of business (required)' : 'Definition: product line (required)'} wide><textarea rows={3} required minLength={3} {...inp('description')} /></Field>
          </div>)}
        {edit.kind === 'pc' && (
          <div className="form-grid">
            <Field label="Plant" hint="a plant can run several lines of business"><select disabled={!isAdd} {...inp('plant')}><option value="">Choose…</option>
              {d.plants.filter((p) => !isAdd || p.active).map((p) => <option key={p.code} value={p.code}>{p.code} · {p.name}</option>)}</select></Field>
            <Field label="Code"><input className="mono" disabled value={`${F.plant || '····'}${F.segment || '·'}${F.productGroup || '·'}`} /></Field>
            <Field label="Segment"><select {...inp('segment')}><option value="">Choose…</option>{units.filter((s) => s.active || s.code === F.segment).map((s) => <option key={s.code} value={s.code}>{s.code} · {s.name}</option>)}</select></Field>
            <Field label="Product group"><select {...inp('productGroup')}><option value="">Choose…</option>{products.filter((s) => s.active || s.code === F.productGroup).map((s) => <option key={s.code} value={s.code}>{s.code} · {s.name}</option>)}</select></Field>
            <Field label="Name" wide><input {...inp('name')} /></Field>
            <Field label="Definition (required)" wide><textarea rows={2} required minLength={3} {...inp('description')} /></Field>
            <ValidityFields F={F} setF={setF} />
          </div>)}
        {edit.kind === 'ccv' && (<>
          <p className="muted small">The cost centre can be posted to only between these dates. With a repeat, the end date rolls forward each period (use “Roll over validity” at year end).</p>
          <div className="form-grid"><ValidityFields F={F} setF={setF} /></div>
        </>)}
        {edit.kind === 'cc' && (() => {
          const pc = d.profitCentres.find((p) => p.code === F.profitCentre)
          const deptsForLe = d.departments.filter((x) => x.active && (!pc || x.legal_entities.includes(pc.le)))
          const entries = cat.templates.filter((t) => t.letter === F.department)
          const taken = new Set(d.costCentres.filter((c) => c.profit_centre === F.profitCentre).map((c) => c.code.slice(-3)))
          const pick = F.pick || []
          const togglePick = (e) => setF({ pick: pick.includes(e) ? pick.filter((x) => x !== e) : [...pick, e] })
          return (<>
            <p className="muted small">A cost centre is a catalogue entry (department letter + number) allocated to a profit centre. Choose the profit centre and the department,
              then tick the entries to allocate. Names and definitions come from the catalogue; to add or change an entry, use the <button type="button" className="link small" onClick={() => { setEdit(null); setTab('cat') }}>Cost centre catalogue</button>.</p>
            <div className="form-grid">
              <Field label="Profit centre"><select {...inp('profitCentre')} onChange={(e) => setF({ profitCentre: e.target.value, pick: [] })}>
                <option value="">Choose…</option>{d.profitCentres.filter((p) => p.active).map((p) => <option key={p.code} value={p.code}>{p.code} · {p.name}</option>)}</select></Field>
              <Field label="Department" hint={pc ? `departments the group gave ${pc.le}` : 'choose the profit centre first'}>
                <select disabled={!pc} value={F.department || ''} onChange={(e) => setF({ department: e.target.value, pick: [] })}>
                  <option value="">Choose…</option>
                  {deptsForLe.map((x) => { const n = cat.templates.filter((t) => t.letter === x.letter && t.active && (!t.plants?.length || t.plants.includes(pc?.plant))).length
                    return <option key={x.letter} value={x.letter}>{x.letter} · {x.name} ({n} {n === 1 ? 'entry' : 'entries'})</option> })}
                </select></Field>
            </div>
            {pc && F.department && (
              <fieldset className="pick-list">
                <legend>Catalogue entries for {F.department} · {d.departments.find((x) => x.letter === F.department)?.name}</legend>
                {!entries.length ? <p className="empty">No entries for this department yet. Add them in the cost centre catalogue.</p> : (
                  <table className="grid">
                    <thead><tr><th></th><th>Entry</th><th>Name and definition</th><th>Cost centre code</th><th></th></tr></thead>
                    <tbody>{entries.map((t) => {
                      const e = t.letter + t.num; const isTaken = taken.has(e)
                      const otherPlant = t.plants?.length > 0 && !t.plants.includes(pc.plant)
                      return (
                        <tr key={e} className={isTaken || !t.active || otherPlant ? 'tint' : ''}>
                          <td><input type="checkbox" aria-label={`Allocate ${e}`} disabled={isTaken || !t.active || otherPlant} checked={isTaken || pick.includes(e)} onChange={() => togglePick(e)} /></td>
                          <td className="mono"><b>{e}</b></td>
                          <td>{t.name}{t.description ? <div className="muted small">{t.description}</div> : <div className="small"><SevText sev="warning" tip="Add a definition in the catalogue">definition missing</SevText></div>}</td>
                          <td className="mono">{pc.code}{e}</td>
                          <td className="small">{isTaken ? <SevText sev="ok" tip={`${pc.code}${e} already exists`}>allocated</SevText>
                            : otherPlant ? <SevText sev="info" tip={`This entry is only for plant ${t.plants.join(', ')}`}>only for {t.plants.join(', ')}</SevText>
                            : !t.active ? <span className="muted">inactive entry</span>
                            : t.plants?.length ? <span className="chip plant-chip" title="Plant-specific entry">{t.plants.join(', ')} only</span> : ''}</td>
                        </tr>)
                    })}</tbody>
                  </table>)}
              </fieldset>)}
          </>)
        })()}
        {edit.kind === 'dept' && (
          <div className="form-grid">
            <Field label="Letter" hint="fixed once used: cost centre codes carry it"><input className="mono" maxLength={1} disabled={!isAdd} {...inp('letter', { upper: true })} /></Field>
            <Field label="Name"><input {...inp('name')} /></Field>
            <Field label="Definition: what the department covers (required)" wide><textarea rows={2} required minLength={3} {...inp('description')} /></Field>
          </div>)}
        {edit.kind === 'sug' && (() => {
          const r = edit.data
          return (<>
            {r.profitCentres?.length > 1 && <div className="form-grid"><Field label="Profit centre at this plant">
              <select value={r.profitCentre} onChange={(e) => openSuggestions(r.plant, e.target.value)}>
                {r.profitCentres.map((x) => <option key={x.code} value={x.code}>{x.code}{x.is_primary ? ' (primary)' : ''}</option>)}</select></Field></div>}
            <p className="muted small">Plant {r.plant} ({r.function} · {PLANT_FUNCTIONS[r.function]}), profit centre <span className="mono">{r.profitCentre}</span>, departments {r.departments.join(', ') || 'none'}.
              These catalogue templates suit its function and departments. Tick the ones to create.</p>
            {!r.suggestions.length ? <p className="empty">No suggestions: give the plant its departments, or add catalogue templates for {r.function}.</p> : (
              <table className="grid">
                <thead><tr><th></th><th>Cost centre</th><th>Name and definition</th><th>Department</th></tr></thead>
                <tbody>{r.suggestions.map((x) => (
                  <tr key={x.code} className={x.already ? 'tint' : ''}>
                    <td className="c"><input type="checkbox" aria-label={`Create ${x.code}`} disabled={x.already} checked={x.already || F.pick.includes(x.template)}
                      onChange={(e) => setF({ pick: e.target.checked ? [...F.pick, x.template] : F.pick.filter((t) => t !== x.template) })} /></td>
                    <td><CcCode code={x.code} d={d} cat={cat} />{x.already && <div className="muted small">exists</div>}</td>
                    <td>{x.name}<div className="muted small">{x.description}</div></td><td>{x.department}</td>
                  </tr>))}</tbody>
              </table>)}
          </>)
        })()}
        {edit.kind === 'tpl' && (
          <div className="form-grid">
            <Field label="Department"><select disabled={!isAdd} {...inp('letter')}>{cat.departments.map((x) => <option key={x.letter} value={x.letter}>{x.letter} · {x.name}</option>)}</select></Field>
            <Field label="Number"><input className="mono" maxLength={2} disabled={!isAdd} value={F.num ?? ''} onChange={(e) => setF({ num: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></Field>
            <Field label="Name" wide><input {...inp('name')} /></Field>
            <Field label="Definition: what this cost centre covers (required)" wide><textarea rows={2} required minLength={3} {...inp('description')} /></Field>
            <div className="field wide"><span>Plant functions it suits (none ticked = all)</span>
              <div className="checks">{Object.entries(PLANT_FUNCTIONS).map(([k, v]) => (
                <label key={k} className="check-item" title={v}><input type="checkbox" checked={(F.plantFunctions || []).includes(k)}
                  onChange={(e) => setF({ plantFunctions: e.target.checked ? [...(F.plantFunctions || []), k] : (F.plantFunctions || []).filter((x) => x !== k) })} /> {k} <span className="muted small">{v}</span></label>))}</div></div>
            <Field label="Segments (letters, comma separated; empty = all)" wide><input {...inp('unitSegments', { upper: true })} /></Field>
            <div className="field wide"><span>Only for these plants (none ticked = every plant). Use it for a cost centre that exists at one plant only, such as a particular production line.</span>
              <div className="checks">{d.plants.map((p) => (
                <label key={p.code} className="check-item" title={p.name}><input type="checkbox" aria-label={`Only for plant ${p.code}`} checked={(F.plants || []).includes(p.code)}
                  onChange={(e) => setF({ plants: e.target.checked ? [...(F.plants || []), p.code] : (F.plants || []).filter((x) => x !== p.code) })} /> <span className="mono">{p.code}</span> <span className="muted small">{p.name}</span></label>))}</div></div>
          </div>)}
      </Panel>)
  })()

  /* ------------------------------------------------ tables */
  const pcGaps = gaps.coverage.filter((c) => c.status === 'none' || c.status === 'only_inactive')
  const errors = gaps.gaps.filter((g) => g.severity === 'error')
  const warnings = gaps.gaps.filter((g) => g.severity === 'warning')
  const GapBanner = ({ objects }) => {
    const list = errors.filter((g) => objects.includes(g.object))
    const warn = warnings.filter((g) => objects.includes(g.object))
    if (!list.length && !warn.length) return null
    return (
      <div className={`alert gap-banner ${list.length ? 'error-soft' : 'warn'}`} role="status">
        <SevIcon sev={list.length ? 'error' : 'warning'} size={20} align="left"
          tip={list.length ? 'Gaps stop postings or checks from working until they are fixed' : 'Warnings should be fixed; nothing is blocked'} />
        <div className="gap-list">
          {list.length > 0 && <b>{list.length} gap{list.length > 1 ? 's' : ''} to fix</b>}
          {list.map((g, i) => {
            const cov = g.object === 'profit_centre' && gaps.coverage.find((c) => c.profit_centre === g.code)
            return (<span key={g.object + g.code + i} className="gap-item">
              <SevIcon sev="error" size={15} tip={g.fix} align="left" /><span className="mono">{g.code}</span> {g.issue}.
              {cov && canEdit && <button className="link small" onClick={() => openSuggestions(cov.plant, cov.profit_centre)}>Suggest cost centres</button>}
              {g.object === 'plant' && canEdit && d.plants.find((p) => p.code === g.code)?.profit_centre && /^Department/.test(g.issue) && <button className="link small" onClick={() => openSuggestions(g.code)}>Suggest cost centres</button>}
            </span>)
          })}
          {warn.length > 0 && <span className="gap-item"><SevIcon sev="warning" size={15} tip={warn.map((g) => `${g.code}: ${g.issue}`).join(' · ')} align="left" />
            {warn.length} warning{warn.length > 1 ? 's' : ''} (hover for the list).</span>}
          <span><button className="link small" onClick={() => setTab('gaps')}>Open the status report</button></span>
        </div>
      </div>
    )
  }
  const addBtn = (kind, form, label) => canEdit && <button className="btn primary small" onClick={() => setEdit({ kind, mode: 'add', form })}>{label}</button>
  const body = {
    group: (
      <div className="card">
        <div className="row-between"><h3>{d.group.name} <span className="muted small mono">{d.group.code}</span></h3>
          {canEdit && <button className="btn small" onClick={() => setEdit({ kind: 'group', mode: 'edit', form: { code: d.group.code, currency: d.group.group_currency, name: d.group.name, description: d.group.description || '', website: d.group.website || '', contactName: d.group.contact_name || '', contactEmail: d.group.contact_email || '', contactPhone: d.group.contact_phone || '', address: d.group.address || { ...EMPTY_ADDR } } })}>Edit</button>}</div>
        <dl className="facts">
          <div><dt>Description</dt><dd>{d.group.description || '-'}</dd></div>
          <div><dt>Group currency</dt><dd>{d.group.group_currency}</dd></div>
          <div><dt>Office</dt><dd>{fmtAddr(d.group.address) || '-'}</dd></div>
          <div><dt>Contact</dt><dd>{[d.group.contact_name, d.group.contact_email, d.group.contact_phone].filter(Boolean).join(' · ') || '-'}</dd></div>
          <div><dt>Website</dt><dd>{d.group.website || '-'}</dd></div>
          <div><dt>Legal entities</dt><dd>{d.legalEntities.length}</dd></div>
        </dl>
        <p className="muted small">Adding, closing or deleting a whole group is done by the platform administrator, not inside the group.</p>
      </div>),
    le: (<>
      <div className="tab-actions">{addBtn('le', { code: '', shortCode: '', name: '', pan: '', entityType: 'company', registrationNo: '', tan: '', incorporationDate: '', regAddress: { ...EMPTY_ADDR }, corpSame: true, corpAddress: { ...EMPTY_ADDR }, jvThresholdInr: '', cutoverDate: '' }, 'Add legal entity')}</div>
      {(() => { const { st, set } = L('le'); const rows = applyList(d.legalEntities, st, LE_COLS, LE_TEXT); return (<>
      <ListBar st={st} set={set} total={d.legalEntities.length} shown={rows.length} placeholder="Search code, name, PAN, CIN, TAN" />
      <table className="grid">
        <thead><tr><SortTh st={st} set={set} k="code">LE</SortTh><SortTh st={st} set={set} k="short">Short</SortTh><SortTh st={st} set={set} k="type">Constitution</SortTh><SortTh st={st} set={set} k="reg">CIN / registration</SortTh><SortTh st={st} set={set} k="pan">PAN</SortTh><th>TAN</th><SortTh st={st} set={set} k="active">Status</SortTh><th></th></tr></thead>
        <tbody>
          {!rows.length && <Empty cols={8} filtered />}
          {rows.map((e) => (<Fragment key={e.code}>
            <tr className={!e.active ? 'tint' : ''}>
              <td><a href="#/org" onClick={(x) => { x.preventDefault(); setOpen(open === e.code ? null : e.code) }}><b>{e.code}</b></a> <span className="muted small">{e.name}</span></td>
              <td className="mono">{e.short_code}</td><td>{ENTITY_TYPES[e.entity_type]}</td><td className="mono small">{e.registration_no || '-'}</td>
              <td className="mono">{e.pan}</td><td className="mono">{e.tan || '-'}</td><td><Status active={e.active} /></td>
              <td><RowActions canEdit={canEdit} onHistory={() => showHistory('legal_entity', e.code)} active={e.active}
                onEdit={() => setEdit({ kind: 'le', mode: 'edit', key: e.code, form: { shortCode: e.short_code, name: e.name, pan: e.pan, entityType: e.entity_type, registrationNo: e.registration_no || '', tan: e.tan || '', incorporationDate: e.incorporation_date || '', website: e.website || '', contactName: e.contact_name || '', contactDesignation: e.contact_designation || '', contactEmail: e.contact_email || '', contactPhone: e.contact_phone || '', jvThresholdInr: e.jv_threshold_inr ?? '', cutoverDate: e.cutover_date || '', regAddress: e.reg_address || { ...EMPTY_ADDR }, corpSame: !e.corp_address, corpAddress: e.corp_address || { ...EMPTY_ADDR } } })}
                onToggle={() => toggle('legal-entities', e.code, e.active)} onDelete={() => remove(`/org/legal-entities/${e.code}`, e.code)}
                deleteNote="Only an entity without GSTINs, journals or cost centres; otherwise deactivate" /></td>
            </tr>
            {open === e.code && (
              <tr className="detail-row"><td colSpan={8}>
                <dl className="facts">
                  <div><dt>Registered office</dt><dd>{fmtAddr(e.reg_address) || '-'}</dd></div>
                  <div><dt>Corporate office</dt><dd>{e.corp_address ? fmtAddr(e.corp_address) : 'Same as registered office'}</dd></div>
                  <div><dt>Contact</dt><dd>{[e.contact_name, e.contact_designation, e.contact_email, e.contact_phone].filter(Boolean).join(' · ') || '-'}</dd></div>
                  <div><dt>Incorporated</dt><dd>{e.incorporation_date || '-'}</dd></div>
                  <div><dt>Approval limit</dt><dd>₹{Number(e.jv_threshold_inr || 0).toLocaleString('en-IN')}</dd></div>
                  <div><dt>Cut-over</dt><dd>{e.cutover_date || '-'}</dd></div>
                  <div><dt>GSTINs</dt><dd>{d.businessPlaces.filter((b) => b.le === e.code).map((b) => b.gstin).join(', ') || '-'}</dd></div>
                  <div><dt>Journals</dt><dd>{e.journals}</dd></div>
                </dl>
              </td></tr>)}
          </Fragment>))}
        </tbody>
      </table></>) })()}
    </>),
    bp: (<>
      <div className="tab-actions">{addBtn('bp', { le: '', code: '', gstin: '', name: '', sapCode: '', tdsSection: '', address: { ...EMPTY_ADDR } }, 'Add GSTIN')}</div>
      {(() => { const { st, set } = L('bp'); const rows = applyList(d.businessPlaces, st, BP_COLS, (b) => [b.code, b.name, b.le, b.gstin, b.state_code, states.find((x) => x.code === b.state_code)?.name, b.sap_code, b.tds_section, fmtAddr(b.address)].join(' ')); return (<>
      <ListBar st={st} set={set} total={d.businessPlaces.length} shown={rows.length} placeholder="Search code, GSTIN, state, address" />
      <table className="grid">
        <thead><tr><SortTh st={st} set={set} k="code">Business place</SortTh><SortTh st={st} set={set} k="le">LE</SortTh><SortTh st={st} set={set} k="gstin">GSTIN</SortTh><SortTh st={st} set={set} k="state">State</SortTh><th>SAP code</th><th>TDS section</th><th>Address</th><SortTh st={st} set={set} k="active">Status</SortTh><th></th></tr></thead>
        <tbody>{!rows.length && <Empty cols={9} filtered />}{rows.map((b) => (
          <tr key={b.code} className={!b.active ? 'tint' : ''}>
            <td><b>{b.code}</b> <span className="muted small">{b.name}</span></td><td><Code c={b.le} tip={def.le(b.le)} /></td><td className="mono">{b.gstin}</td>
            <td>{b.state_code} {states.find((s) => s.code === b.state_code)?.abbr}</td><td className="mono">{b.sap_code || '-'}</td><td className="mono">{b.tds_section || '-'}</td>
            <td className="small">{fmtAddr(b.address) || <span className="muted">-</span>}</td><td><Status active={b.active} /></td>
            <td><RowActions canEdit={canEdit} onHistory={() => showHistory('business_place', b.code)} active={b.active}
              onEdit={() => setEdit({ kind: 'bp', mode: 'edit', key: b.code, form: { le: b.le, code: b.code, gstin: b.gstin, name: b.name, sapCode: b.sap_code || '', tdsSection: b.tds_section || '', address: b.address || { ...EMPTY_ADDR, stateCode: b.state_code } } })}
              onToggle={() => toggle('business-places', b.code, b.active)} onDelete={() => remove(`/org/business-places/${b.code}`, b.code)} /></td>
          </tr>))}</tbody>
      </table></>) })()}
    </>),
    plant: (<>
      <div className="tab-actions">{addBtn('plant', { le: '', businessPlace: '', number: '', name: '', nameTouched: false, function: '', contactName: '', contactPhone: '', segment: '', productGroup: '', departments: [], deptTouched: false, address: { ...EMPTY_ADDR } }, 'Add plant')}</div>
      <GapBanner objects={['plant']} />
      {(() => { const { st, set } = L('plant'); const rows = applyList(d.plants, st, PLANT_COLS, (p) => [p.code, p.name, p.le, p.business_place, p.function, PLANT_FUNCTIONS[p.function], p.profit_centre, (p.departments || []).join(' '), fmtAddr(p.address)].join(' ')); return (<>
      <ListBar st={st} set={set} total={d.plants.length} shown={rows.length} placeholder="Search code, name, function, city" gaps="Without profit centre or departments" />
      <table className="grid">
        <thead><tr><SortTh st={st} set={set} k="code">Plant</SortTh><SortTh st={st} set={set} k="name">Name</SortTh><SortTh st={st} set={set} k="le">LE</SortTh><SortTh st={st} set={set} k="bp">GSTIN</SortTh><SortTh st={st} set={set} k="fn">Function</SortTh><SortTh st={st} set={set} k="pc">Profit centre</SortTh><th>Departments</th><SortTh st={st} set={set} k="city">Address</SortTh><SortTh st={st} set={set} k="active">Status</SortTh><th></th></tr></thead>
        <tbody>{!rows.length && <Empty cols={10} filtered />}{rows.map((p) => (
          <tr key={p.code} className={!p.active ? 'tint' : ''}>
            <td className="mono">{p.code}</td><td>{p.name}</td><td><Code c={p.le} tip={def.le(p.le)} /></td><td><Code c={p.business_place} tip={def.bp(p.business_place)} /></td>
            <td>{p.function ? <>{p.function} <span className="muted small">{PLANT_FUNCTIONS[p.function]}</span></> : '-'}</td>
            <td className="mono">{p.profit_centre ? <>{p.profit_centres.map((c) => <Code key={c} chip c={c + (c === p.profit_centre ? ' ★' : '')} className={c === p.profit_centre ? 'primary-chip' : ''} tip={def.pc(c)} />)}</>
              : (p.active ? <SevText sev="error" tip="An active plant needs a profit centre: choose its segment and product group">none yet</SevText> : <span className="muted small">none</span>)}</td>
            <td>{p.departments?.length ? p.departments.map((l) => <Code key={l} chip c={l} tip={def.dept(l)} />) : <SevText sev="warning" tip="No departments chosen, so no cost centres are suggested for this plant">none</SevText>}</td>
            <td className="small">{fmtAddr(p.address) || <span className="muted">-</span>}</td><td><Status active={p.active} /></td>
            <td><RowActions canEdit={canEdit} onHistory={() => showHistory('plant', p.code)} active={p.active}
              onEdit={() => { const pc = d.profitCentres.find((x) => x.plant === p.code); setEdit({ kind: 'plant', mode: 'edit', key: p.code, form: { le: p.le, businessPlace: p.business_place, name: p.name, nameTouched: p.name !== autoPlantName(p.function, p.address?.city), function: p.function || '', contactName: p.contact_name || '', contactPhone: p.contact_phone || '', segment: pc?.segment || '', productGroup: pc?.product_group || '', departments: p.departments || [], deptTouched: true, address: p.address || { ...EMPTY_ADDR } } }) }}
              onToggle={() => toggle('plants', p.code, p.active)} onDelete={() => remove(`/org/plants/${p.code}`, p.code)}
              extra={p.profit_centre ? <button className="link small" onClick={() => openSuggestions(p.code)}>Cost centres</button> : null} /></td>
          </tr>))}</tbody>
      </table></>) })()}
    </>),
    ...Object.fromEntries([['seg', units, 'unit', 'Add segment'], ['pg', products, 'product', 'Add product group']].map(([k, list, kind, label]) => [k, (<>
      <div className="tab-actions">{addBtn(k, { code: '', name: '', description: '' }, label)}</div>
      {(() => { const { st, set } = L(k); const rows = applyList(list, st, SEG_COLS, (x) => [x.code, x.name, x.description].join(' ')); return (<>
      <ListBar st={st} set={set} total={list.length} shown={rows.length} placeholder="Search letter, name, definition" />
      <table className="grid">
        <thead><tr><SortTh st={st} set={set} k="code">Letter</SortTh><SortTh st={st} set={set} k="name">Name</SortTh><th>Definition</th><SortTh st={st} set={set} k="pcs" className="num">Profit centres</SortTh><SortTh st={st} set={set} k="active">Status</SortTh><th></th></tr></thead>
        <tbody>{!rows.length && <Empty cols={6} filtered />}{rows.map((s) => (
          <tr key={s.code} className={!s.active ? 'tint' : ''}>
            <td className="mono"><b>{s.code}</b></td><td>{s.name}</td><td className="small">{s.description || <SevText sev="warning" tip="Add a definition so users know what belongs here">definition missing</SevText>}</td>
            <td className="num">{s.profit_centres}</td><td><Status active={s.active} /></td>
            <td><RowActions canEdit={canEdit} onHistory={() => showHistory(kind === 'unit' ? 'segment' : 'product_group', s.code)} active={s.active}
              onEdit={() => setEdit({ kind: k, mode: 'edit', key: s.code, form: { code: s.code, name: s.name, description: s.description || '' } })}
              onToggle={() => toggle(`segments-${kind}`, s.code, s.active)} onDelete={() => remove(`/org/segments/${kind}/${s.code}`, s.code)} /></td>
          </tr>))}</tbody>
      </table></>) })()}
    </>)])),
    pc: (<>
      <div className="tab-actions">{addBtn('pc', { plant: '', segment: '', productGroup: '', name: '', description: '' }, 'Add profit centre')}</div>
      <GapBanner objects={['profit_centre', 'plant']} />
      {(() => { const { st, set } = L('pc'); const rows = applyList(d.profitCentres, st, { ...PC_COLS, __gap: (p) => gaps.coverage.some((c) => c.profit_centre === p.code && (c.status === 'none' || c.status === 'only_inactive' || c.departments_gap.length > 0)) }, (p) => [p.code, p.name, p.plant, p.segment, p.product_group, p.le, units.find((x) => x.code === p.segment)?.name, products.find((x) => x.code === p.product_group)?.name].join(' ')); return (<>
      <ListBar st={st} set={set} total={d.profitCentres.length} shown={rows.length} placeholder="Search code, plant, segment, product group" gaps="With gaps" />
      <table className="grid">
        <thead><tr><SortTh st={st} set={set} k="code">Profit centre</SortTh><SortTh st={st} set={set} k="plant">Plant</SortTh><th title="One per plant: carries plant-wide items">Primary</th><SortTh st={st} set={set} k="seg">Segment</SortTh><SortTh st={st} set={set} k="pg">Product group</SortTh><SortTh st={st} set={set} k="le">LE</SortTh><SortTh st={st} set={set} k="ccs" className="num">Cost centres</SortTh><th>Validity</th><SortTh st={st} set={set} k="active">Status</SortTh><th></th></tr></thead>
        <tbody>{!rows.length && <Empty cols={10} filtered />}{rows.map((p) => (
          <tr key={p.code} className={!p.active ? 'tint' : ''}>
            <td><span className="mono"><b>{p.code}</b></span> <span className="muted small">{p.name}</span></td><td><Code c={p.plant} tip={def.plant(p.plant)} /></td>
            <td>{p.is_primary ? <SevText sev="ok" tip={`Primary profit centre of plant ${p.plant}`}>primary</SevText>
              : canEdit && p.active ? <button className="link small" onClick={() => run(() => api(`/org/profit-centres/${p.code}/primary`, { method: 'POST' }), `${p.code} is now the primary profit centre of plant ${p.plant}.`)}>Make primary</button> : ''}</td>
            <td>{p.segment} <span className="muted small">{units.find((s) => s.code === p.segment)?.name}</span></td>
            <td>{p.product_group} <span className="muted small">{products.find((s) => s.code === p.product_group)?.name}</span></td>
            <td><Code c={p.le} tip={def.le(p.le)} /></td><td className="num">{(() => { const cv = gaps.coverage.find((c) => c.profit_centre === p.code)
              if (!cv) return p.cost_centres
              if (cv.status === 'none' || cv.status === 'only_inactive') return <SevText sev="error" tip="No active cost centre: expense and income cannot be posted to this profit centre">{cv.cc_active}</SevText>
              if (cv.departments_gap.length) return <SevText sev="error" tip={`Departments ${cv.departments_gap.join(', ')} are ticked on plant ${cv.plant} but have no active cost centre`}>{cv.cc_active}</SevText>
              return cv.cc_active })()}</td><td className="small">{validityText(p)}</td><td><Status active={p.active} /></td>
            <td><RowActions canEdit={canEdit} onHistory={() => showHistory('profit_centre', p.code)} active={p.active}
              onEdit={() => setEdit({ kind: 'pc', mode: 'edit', key: p.code, form: { plant: p.plant, segment: p.segment, productGroup: p.product_group, name: p.name, description: p.description || '', validFrom: p.valid_from, validTo: p.valid_to || '', renew: p.renew } })}
              onToggle={() => toggle('profit-centres', p.code, p.active)} onDelete={() => remove(`/org/profit-centres/${p.code}`, p.code)} /></td>
          </tr>))}</tbody>
      </table></>) })()}
    </>),
    dept: (() => {
      const all = d.departments
      const { st, set } = L('dept')
      const list = applyList(all, st, {}, (x) => [x.letter, x.name, x.description].join(' '))
      const filtered = list.length !== all.length
      const move = (i, dir) => { const l = all.map((x) => x.letter); const j = i + dir; [l[i], l[j]] = [l[j], l[i]]
        run(() => api('/org/departments-order', { method: 'PUT', body: { letters: l } }), 'Order saved.') }
      const giveTo = (le, letter, on) => {
        const cur = all.filter((x) => x.legal_entities.includes(le)).map((x) => x.letter)
        const letters = on ? [...cur, letter] : cur.filter((x) => x !== letter)
        run(() => api(`/org/legal-entities/${le}/departments`, { method: 'PUT', body: { letters } }), `${letter} ${on ? 'given to' : 'withdrawn from'} ${le}.`)
      }
      return (<>
        <div className="explain"><b>Group control.</b> Departments are defined once for the group: one letter each (the functional area), so up to 26;
          the two digits after the letter in a cost centre code carry up to 100 departments or cost centres within each, e.g. <span className="mono">D01</span> Accounts, <span className="mono">D02</span> Taxation.
          Tick a legal entity's column to let it use the department; its plants and cost centres can then use it. A department in use at an entity cannot be withdrawn from it.</div>
        <div className="tab-actions">{addBtn('dept', { letter: '', name: '', description: '' }, 'Add department')}</div>
        <ListBar st={st} set={set} total={all.length} shown={list.length} placeholder="Search letter, name, definition" />
        {filtered && <p className="muted small">Clear the search to change the order.</p>}
        <table className="grid">
          <thead><tr><th>Order</th><th>Letter</th><th>Name and definition</th>
            {d.legalEntities.map((e) => <th key={e.code} className="c"><Code c={e.code} tip={def.le(e.code)} /></th>)}
            <th className="num">Templates</th><th className="num">Plants</th><th className="num">Cost centres</th><th>Status</th><th></th></tr></thead>
          <tbody>{list.map((x, i) => (
            <tr key={x.letter} className={!x.active ? 'tint' : ''}>
              <td className="nowrap">{canEdit && <>
                <button className="link small" disabled={filtered || i === 0 || busy} onClick={() => move(i, -1)} aria-label={`Move ${x.letter} up`}>↑</button>
                <button className="link small" disabled={filtered || i === all.length - 1 || busy} onClick={() => move(i, 1)} aria-label={`Move ${x.letter} down`}>↓</button></>}</td>
              <td className="mono"><b>{x.letter}</b></td>
              <td>{x.name}{x.description ? <div className="muted small">{x.description}</div> : <div className="small"><SevText sev="warning" tip="Add a definition so users know what belongs here">definition missing</SevText></div>}</td>
              {d.legalEntities.map((e) => (
                <td key={e.code} className="c"><input type="checkbox" aria-label={`${x.letter} for ${e.code}`} disabled={!canEdit || busy || (!x.active && !x.legal_entities.includes(e.code))}
                  checked={x.legal_entities.includes(e.code)} onChange={(ev) => giveTo(e.code, x.letter, ev.target.checked)} /></td>))}
              <td className="num">{x.templates}</td><td className="num">{x.plants}</td><td className="num">{x.cost_centres}</td>
              <td><Status active={x.active} /></td>
              <td><RowActions canEdit={canEdit} onHistory={() => showHistory('department', x.letter)} active={x.active}
                onEdit={() => setEdit({ kind: 'dept', mode: 'edit', key: x.letter, form: { letter: x.letter, name: x.name, description: x.description || '' } })}
                onToggle={() => toggle('departments', x.letter, x.active)} onDelete={() => remove(`/org/departments/${x.letter}`, x.letter)}
                deleteNote="Only a department with no templates, plants or cost centres" /></td>
            </tr>))}</tbody>
        </table>
      </>)
    })(),
    cc: (<>
      <div className="explain">A cost centre code reads <span className="cc-code"><span className="seg s0">nn</span><span className="seg s1">cc</span><span className="seg s2">s</span><span className="seg s3">p</span><span className="seg s4">dxx</span></span>:
        plant number · legal entity short code · segment · product group · department letter and number. Hover over a part to see what it stands for.</div>
      <GapBanner objects={['profit_centre', 'plant']} />
      <div className="tab-actions">{canEdit && <button className="btn" title="Extend every repeating validity so it covers today" onClick={() => run(async () => {
          const r = await api('/org/validity/rollover', { method: 'POST', body: {} })
          setPendingNote(r.length ? `Rolled over: ${r.map((x) => `${x.code} to ${x.valid_to}`).join(', ')}.` : 'Nothing to roll over.') }, null)}>Roll over validity</button>}{' '}
        {addBtn('cc', { profitCentre: '', department: '', pick: [] }, 'Allocate cost centres')}</div>
      {(() => { const { st, set } = L('cc'); const rows = applyList(d.costCentres, st, { ...CC_COLS, __gap: (c) => !c.description }, (c) => [c.code, c.name, c.description, c.dept_letter, c.department, c.profit_centre, d.profitCentres.find((p) => p.code === c.profit_centre)?.plant].join(' ')); return (<>
      <ListBar st={st} set={set} total={d.costCentres.length} shown={rows.length} placeholder="Search code, name, definition, department, profit centre" gaps="Definition missing" />
      <table className="grid">
        <thead><tr><SortTh st={st} set={set} k="code">Cost centre</SortTh><SortTh st={st} set={set} k="name">Name and definition</SortTh><SortTh st={st} set={set} k="dept">Department</SortTh><SortTh st={st} set={set} k="pc">Profit centre</SortTh><th>Validity</th><SortTh st={st} set={set} k="active">Status</SortTh><th></th></tr></thead>
        <tbody>{!rows.length && <Empty cols={7} filtered={d.costCentres.length > 0} />}{rows.map((c) => (
          <tr key={c.code} className={!c.active ? 'tint' : ''}>
            <td><CcCode code={c.code} d={d} cat={cat} /></td>
            <td>{c.name}{c.description ? <div className="muted small">{c.description}</div> : <div className="small"><SevText sev="warning" tip="Add a definition so users know what belongs here">definition missing</SevText></div>}</td>
            <td>{c.dept_letter ? `${c.dept_letter} · ${c.department}` : '-'}</td><td><Code c={c.profit_centre} tip={def.pc(c.profit_centre)} /></td><td className="small">{validityText(c)}</td>
            <td><Status active={c.active} /></td>
            <td><RowActions canEdit={canEdit} extra={<button className="link small" onClick={() => setEdit({ kind: 'ccv', mode: 'edit', key: c.code, form: { validFrom: c.valid_from, validTo: c.valid_to || '', renew: c.renew } })}>Validity</button>}
              onHistory={() => showHistory('cost_centre', c.code)} active={c.active}
              onToggle={() => toggle('cost-centres', c.code, c.active)} onDelete={() => remove(`/org/cost-centres/${c.code}`, c.code)}
              deleteNote="Not the last active cost centre of an active profit centre" /></td>
          </tr>))}</tbody>
      </table></>) })()}
    </>),
    gov: <Governance gov={gov} run={run} setPendingNote={setPendingNote} L={L} />,
    gaps: <StatusReport d={d} cat={cat} gaps={gaps} canEdit={canEdit} openSuggestions={openSuggestions} L={L} onRefresh={() => run(async () => {}, 'Report refreshed.')} />,
    cat: (() => {
      const plantOf = (pc) => d.plants.find((p) => p.code === pc.plant)
      const fitsPc = (t, pc) => { const pl = plantOf(pc); return (!t.plants?.length || t.plants.includes(pc.plant)) && (!t.unit_segments?.length || t.unit_segments.includes(pc.segment))
        && (!t.plant_functions?.length || t.plant_functions.includes(pl?.function)) && (pl?.departments || []).includes(t.letter) }
      const fits = (t, seg) => !t.unit_segments?.length || t.unit_segments.includes(seg)
      const existing = new Set(d.costCentres.map((c) => c.code))
      const plan = d.profitCentres.filter((p) => p.active).map((p) => ({
        pc: p, codes: cat.templates.filter((t) => t.active && fitsPc(t, p)).map((t) => ({ code: `${p.code}${t.letter}${t.num}`, name: t.name }))
          .filter((x) => !existing.has(x.code)),
      }))
      const ex = d.profitCentres.find((p) => p.segment === 'P') || d.profitCentres[0]
      const exT = cat.templates.find((t) => ex && fitsPc(t, ex) && t.plant_functions?.length) || cat.templates[0]
      return (<>
        <div className="explain">
          <b>How the catalogue works.</b> A cost centre code reads <span className="mono">nn cc s p d xx</span>: plant number, legal entity short code,
          segment, product group, then the department letter and number. The department letter and number come from this catalogue, where each
          template carries the definition of that cost centre and the plant functions it suits.
          A plant is offered the templates for its function and for the departments it has (set on the plant), and you choose which to create.
          {ex && exT && <> Example: template <span className="mono">{exT.letter}{exT.num}</span> “{exT.name}” (for {exT.plant_functions?.join(', ') || 'all functions'}) at plant {ex.plant}
            ({plantOf(ex)?.function}) becomes cost centre <b className="mono">{ex.code}{exT.letter}{exT.num}</b>.</>}
        </div>
        <div className="tab-actions">{addBtn('tpl', { letter: 'A', num: '', name: '', description: '', unitSegments: '', plantFunctions: [], plants: [] }, 'Add catalogue entry')}</div>
        {(() => { const { st, set } = L('cat'); const rows = applyList(cat.templates, st, TPL_COLS, (t) => [t.letter + t.num, t.name, t.description, cat.departments.find((x) => x.letter === t.letter)?.name, (t.plant_functions || []).join(' '), (t.unit_segments || []).join(' ')].join(' ')); return (<>
        <ListBar st={st} set={set} total={cat.templates.length} shown={rows.length} placeholder="Search code, name, definition, function" />
        <table className="grid">
          <thead><tr><SortTh st={st} set={set} k="code">Code</SortTh><SortTh st={st} set={set} k="dept">Department</SortTh><SortTh st={st} set={set} k="name">Name and definition</SortTh><th>Plant functions</th><th>Segments</th><th title="Plants it may be allocated at">Plants</th><th title="Plants whose function and departments suit this entry">Suggested for</th><th>Allocated to</th><SortTh st={st} set={set} k="active">Status</SortTh><th></th></tr></thead>
          <tbody>
            {!rows.length && <Empty cols={10} filtered={cat.templates.length > 0} />}
            {rows.map((t) => (
              <tr key={t.letter + t.num} className={!t.active ? 'tint' : ''}>
                <td className="mono"><b>{t.letter}{t.num}</b></td><td>{cat.departments.find((x) => x.letter === t.letter)?.name}</td>
                <td>{t.name}{t.description ? <div className="muted small">{t.description}</div> : <div className="small"><SevText sev="warning" tip="Add a definition so users know what belongs here">definition missing</SevText></div>}</td>
                <td>{t.plant_functions?.length ? t.plant_functions.map((c) => <Code key={c} chip c={c} tip={PLANT_FUNCTIONS[c]} />) : <span className="muted">all</span>}</td>
                <td>{t.unit_segments?.length ? t.unit_segments.map((c) => <Code key={c} chip c={c} tip={def.seg(c)} />) : <span className="muted">all</span>}</td>
                <td>{t.plants?.length ? t.plants.map((c) => <Code key={c} chip c={c} className="plant-chip" tip={`Only for plant ${c}: ${def.plant(c) || ''}`} />) : <span className="muted">all</span>}</td>
                <td className="small">{(() => { const at = d.profitCentres.filter((p) => fitsPc(t, p)).map((p) => p.plant).filter((x, i, a) => a.indexOf(x) === i); return at.length ? at.map((x) => <Code key={x} chip c={x} tip={def.plant(x)} />) : <span className="muted">no plant yet</span> })()}</td>
                <td className="mono small">{(() => { const at = d.costCentres.filter((c) => c.code.endsWith(t.letter + t.num) && c.dept_letter === t.letter).map((c) => c.profit_centre); return at.length ? at.map((x) => <Code key={x} chip c={x} tip={def.pc(x)} />) : <span className="muted">-</span> })()}</td>
                <td><Status active={t.active} /></td>
                <td><RowActions canEdit={canEdit} active={t.active} onHistory={() => showHistory('catalogue_entry', t.letter + t.num)}
                  onDelete={() => removeType('catalogue_entry', t.letter + t.num)}
                  onEdit={() => setEdit({ kind: 'tpl', mode: 'edit', key: `${t.letter}${t.num}`, form: { letter: t.letter, num: t.num, name: t.name, description: t.description || '', unitSegments: (t.unit_segments || []).join(', '), plantFunctions: t.plant_functions || [], active: t.active, plants: t.plants || [] } })}
                  onToggle={() => run(() => api('/org/cc-catalogue/templates', { method: 'POST', body: { letter: t.letter, num: t.num, name: t.name, description: t.description, unitSegments: t.unit_segments, plantFunctions: t.plant_functions, active: !t.active } }), `Catalogue entry ${t.letter}${t.num} ${t.active ? 'deactivated' : 'activated'}.`)} /></td>
              </tr>))}
          </tbody>
        </table></>) })()}
        {cat.templates.length > 0 && (
          <div className="card">
            <h3>Create from catalogue</h3>
            <p className="muted small">What each profit centre would get now from its plant's function and departments (cost centres it already has are not repeated). To pick only some, use “Cost centres” on the plant.</p>
            <table className="grid">
              <thead><tr><th>Profit centre</th><th>Segment</th><th>Would create</th><th></th></tr></thead>
              <tbody>{plan.map(({ pc, codes }) => (
                <tr key={pc.code}>
                  <td><span className="mono"><b>{pc.code}</b></span> <span className="muted small">{pc.name}</span></td>
                  <td>{pc.segment} <span className="muted small">{units.find((u) => u.code === pc.segment)?.name}</span></td>
                  <td className="small">{codes.length ? codes.map((x) => <Code key={x.code} chip c={x.code.slice(-3)} tip={`${x.code}: ${x.name}`} />) : <span className="muted">nothing new</span>}</td>
                  <td>{canEdit && codes.length > 0 && <button className="btn small" onClick={() => generate(pc.code)}>Create {codes.length}</button>}</td>
                </tr>))}</tbody>
            </table>
          </div>)}
      </>)
    })(),
  }

  return (
    <section>
      <div className="page-head"><h1>Organisation structure <small>OX18</small></h1></div>
      <div className="tabs" role="tablist">
        {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => { setTab(k); setEdit(null); setConfirm(null); setHist(null); setNote(null); setError(null) }}>{l}{k === 'gaps' && errors.length > 0 && <span className="badge bad" aria-label={`${errors.length} gaps`}>{errors.length}</span>}{k === 'gaps' && !errors.length && warnings.length > 0 && <span className="badge warn-badge" aria-label={`${warnings.length} warnings`}>{warnings.length}</span>}{k === 'gov' && (() => { const n = gov.requests.filter((r) => r.status === 'pending').length + gov.changes.filter((c) => c.status === 'provisional').length
  return n > 0 && <span className="badge warn-badge" aria-label={`${n} waiting`}>{n}</span> })()}</button>)}
      </div>
      <p className="muted small tab-help">{TAB_HELP[tab]}</p>
      <ErrorBox error={error} />
      {note && <div className="alert ok">{note}</div>}
      {confirm && (() => {
        const blocks = confirm.rows.filter((r) => r.effect === 'blocks'); const withIt = confirm.rows.filter((r) => r.effect === 'with')
        const verb = confirm.action === 'delete' ? 'Delete' : confirm.action === 'activate' ? 'Activate' : 'Deactivate'
        return (
          <div className="card edit-panel" role="dialog" aria-label={`${verb} ${confirm.code}`}>
            <div className="row-between"><h3>{verb} <span className="mono">{confirm.code}</span>?</h3><button type="button" className="link" onClick={() => setConfirm(null)}>Close</button></div>
            {blocks.length > 0 ? (<>
              <p><SevText sev="error" tip="Child entries must be rolled back before their parent can go">Not yet: roll these back first.</SevText></p>
              <ul className="impact-list">{blocks.map((r) => <li key={r.kind}><SevIcon sev="error" size={15} tip={`${r.n} ${r.kind} still depend on ${confirm.code}`} align="left" />
                <span><b>{r.n} {r.kind}</b>{r.codes && <span className="mono small"> · {r.codes}</span>}</span></li>)}</ul>
              <p className="muted small">Remove or move each of them, then delete again. To stop using {confirm.code} now, deactivate it instead.</p>
              <div className="actions"><button type="button" className="btn" onClick={() => setConfirm(null)}>Close</button></div>
            </>) : (<>
              {withIt.length > 0 ? (<>
                <p>{confirm.action === 'delete' ? 'These are part of it and are removed with it:' : 'These are below it and will be deactivated with it (reactivating it later does not reactivate them):'}</p>
                <ul className="impact-list">{withIt.map((r) => <li key={r.kind}><SevIcon sev="warning" size={15} tip={confirm.action === 'delete' ? 'Removed together' : 'Deactivated together'} align="left" />
                  <span><b>{r.n} {r.kind}</b>{r.codes && <span className="mono small"> · {r.codes}</span>}</span></li>)}</ul>
              </>) : <p className="muted">Nothing depends on it.{confirm.action === 'delete' ? ' The change is recorded in the audit trail.' : ''}</p>}
              {confirm.action === 'delete' && (<>
                <p className="small"><SevText sev="info" tip="Decision of 20 Dec 2026: deletions need a second person">Deleting needs approval:</SevText> the ERP MDM Manager raises the request, the ERP Controller approves it, and only then is it deleted.</p>
                <label className="field wide"><span>Reason for deleting (required)</span>
                  <textarea rows={2} value={confirm.reason || ''} onChange={(e) => setConfirm({ ...confirm, reason: e.target.value })} /></label>
              </>)}
              {confirm.second && (<>
                <p className="small"><SevText sev="info" tip="Set in the Governance tab: this action needs a second person">{verb === 'Activate' ? 'Activating' : 'Deactivating'} needs approval:</SevText> a request goes to the ERP Controller; nothing changes until it is approved.</p>
                <label className="field wide"><span>Reason (required)</span>
                  <textarea rows={2} value={confirm.reason || ''} onChange={(e) => setConfirm({ ...confirm, reason: e.target.value })} /></label>
              </>)}
              <div className="actions">
                <button type="button" className="btn primary danger" disabled={busy || ((confirm.action === 'delete' || confirm.second) && (confirm.reason || '').trim().length < 5)}
                  onClick={() => confirm.go(confirm.reason)}>{confirm.action === 'delete' ? 'Request deletion' : verb}{withIt.length ? ` with ${withIt.reduce((a, r) => a + r.n, 0)} ${confirm.action === 'delete' ? 'parts' : 'below'}` : ''}</button>
                <button type="button" className="btn" onClick={() => setConfirm(null)}>Cancel</button></div>
            </>)}
          </div>)
      })()}
      {hist && (
        <div className="card edit-panel" role="dialog" aria-label={`History of ${hist.code}`}>
          <div className="row-between"><h3>History of <span className="mono">{hist.code}</span></h3><button type="button" className="link" onClick={() => setHist(null)}>Close</button></div>
          <p className="muted small">Every change from the audit trail: who, when, which field, from what to what, and why (with the approval request where there was one).</p>
          {!hist.rows.length ? <p className="muted">No changes recorded.</p> : (
            <table className="grid">
              <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Field</th><th>From</th><th>To</th><th>Reason / request</th></tr></thead>
              <tbody>{hist.rows.map((h, i) => (
                <tr key={i} className={i > 0 && hist.rows[i - 1].seq === h.seq ? 'same-event' : ''}>
                  <td className="small">{i > 0 && hist.rows[i - 1].seq === h.seq ? '' : new Date(h.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td className="small">{i > 0 && hist.rows[i - 1].seq === h.seq ? '' : h.by_user}</td>
                  <td className="small">{i > 0 && hist.rows[i - 1].seq === h.seq ? '' : ({ insert: 'Created', update: 'Changed', delete: 'Deleted' }[h.action.toLowerCase()] || h.action)}</td>
                  <td>{h.field.replace(/_id$/, '').replaceAll('_', ' ')}</td>
                  <td className="mono small hist-val">{h.old_value ?? '–'}</td><td className="mono small hist-val">{h.new_value ?? '–'}</td>
                  <td className="small">{h.request_no ? <span className="chip">Request {h.request_no}</span> : null} {h.reason?.replace(/^Request \d+: /, '') || ''}</td>
                </tr>))}</tbody>
            </table>)}
        </div>)}
      {panel}
      {body[tab]}
    </section>
  )
}
