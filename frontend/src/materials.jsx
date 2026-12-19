import { useEffect, useState } from 'react'
import { api } from './api'
import { ErrorBox } from './journals'

const PROC = { F: 'Buy', E: 'Make', X: 'Buy or make' }
const MRP = { ND: 'No planning', PD: 'MRP', VB: 'Reorder point' }
const fmt = (n) => (n == null || n === '' ? '' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 4 }))

/* ================================================================== material types (OMS2) */
export function MaterialTypes({ ctx }) {
  const [types, setTypes] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => { api('/materials/types').then(setTypes).catch(setError) }, [])
  if (!types) return <div><ErrorBox error={error} /><p className="muted">Loading…</p></div>
  return (
    <section>
      <div className="page-head"><h1>Material types <small>OMS2</small></h1></div>
      <div className="alert">
        Each type owns a 10-digit number range. Price control comes from the type: V moving average (raw, bought and
        non-valuated goods), S standard price (semi-finished, finished and co-products). It cannot be chosen per plant.
      </div>
      <ErrorBox error={error} />
      <table className="grid">
        <thead><tr><th>Type</th><th>Name</th><th>Number range</th><th>Next number</th><th>Price control</th><th>Valuation class</th><th>Buy</th><th>Make</th><th>Sell</th><th className="num">Materials</th></tr></thead>
        <tbody>
          {types.map((t) => (
            <tr key={t.code}>
              <td className="mono">{t.code}</td><td>{t.name}</td>
              <td className="mono">{t.range_from} – {t.range_to}</td><td className="mono">{t.next_number}</td>
              <td>{t.price_control === 'S' ? 'S · standard' : 'V · moving average'}</td>
              <td className="mono">{t.valuated ? t.valuation_class : <span className="muted">not valuated</span>}</td>
              <td className="c">{t.can_buy ? '✓' : ''}</td><td className="c">{t.can_make ? '✓' : ''}</td><td className="c">{t.can_sell ? '✓' : ''}</td>
              <td className="num">{t.materials}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

/* ================================================================== materials (MM01 / MM03) */
const EMPTY = { materialType: 'ZROH', materialGroup: '', description: '', baseUom: 'KG', hsnCode: '', netWeight: '', grossWeight: '', weightUom: 'KG', batchManaged: false, shelfLifeDays: '' }

export function Materials({ ctx, code: initial }) {
  const [list, setList] = useState(null)
  const [q, setQ] = useState('')
  const [type, setType] = useState('')
  const [types, setTypes] = useState([])
  const [uoms, setUoms] = useState([])
  const [groups, setGroups] = useState([])
  const [plants, setPlants] = useState([])
  const [sel, setSel] = useState(initial || null)
  const [mat, setMat] = useState(null)
  const [error, setError] = useState(null)
  const [note, setNote] = useState(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [ext, setExt] = useState({ plant: '', procurement: 'F', standardPrice: '', mrpType: 'ND', reorderPoint: '', purchasingGroup: '' })
  const [alt, setAlt] = useState({ altUom: 'CS', numerator: '', denominator: '1' })
  const canEdit = ctx.can('master.manage')

  const loadList = () => api(`/materials/materials?q=${encodeURIComponent(q)}&type=${type}`).then(setList).catch(setError)
  useEffect(() => {
    Promise.all([api('/materials/types'), api('/materials/uoms'), api('/materials/groups'), api('/org/structure')])
      .then(([t, u, g, o]) => { setTypes(t); setUoms(u); setGroups(g); setPlants(o.plants) }).catch(setError)
  }, [])
  useEffect(() => { const t = setTimeout(loadList, 200); return () => clearTimeout(t) }, [q, type]) // eslint-disable-line react-hooks/exhaustive-deps
  const open = (c) => { setSel(c); setMat(null); setCreating(false); api(`/materials/materials/${c}`).then(setMat).catch(setError) }
  useEffect(() => { if (initial) open(initial) }, [initial]) // eslint-disable-line react-hooks/exhaustive-deps

  const tp = types.find((t) => t.code === form.materialType)
  const create = async (e) => {
    e.preventDefault(); setError(null); setNote(null)
    const num = (v) => (v === '' ? undefined : Number(v))
    const body = { materialType: form.materialType, materialGroup: form.materialGroup, description: form.description, baseUom: form.baseUom,
      hsnCode: form.hsnCode || undefined, netWeight: num(form.netWeight), grossWeight: num(form.grossWeight),
      weightUom: form.netWeight || form.grossWeight ? form.weightUom : undefined, batchManaged: form.batchManaged, shelfLifeDays: num(form.shelfLifeDays) }
    try { const m = await api('/materials/materials', { method: 'POST', body }); setNote(`Material ${m.code} created.`); setForm(EMPTY); await loadList(); open(m.code) }
    catch (err) { setError(err) }
  }
  const extend = async (e) => {
    e.preventDefault(); setError(null); setNote(null)
    const body = { plant: ext.plant, procurement: ext.procurement, mrpType: ext.mrpType,
      standardPrice: ext.standardPrice === '' ? undefined : Number(ext.standardPrice),
      reorderPoint: ext.reorderPoint === '' ? undefined : Number(ext.reorderPoint), purchasingGroup: ext.purchasingGroup || undefined }
    try { await api(`/materials/materials/${sel}/plants`, { method: 'POST', body }); setNote(`${sel} saved for plant ${ext.plant}.`); open(sel); loadList() }
    catch (err) { setError(err) }
  }
  const addAlt = async (e) => {
    e.preventDefault(); setError(null)
    try { await api(`/materials/materials/${sel}/uoms`, { method: 'POST', body: { altUom: alt.altUom, numerator: Number(alt.numerator), denominator: Number(alt.denominator || 1) } }); open(sel) }
    catch (err) { setError(err) }
  }
  const toggleBlock = async () => {
    try { await api(`/materials/materials/${sel}`, { method: 'PUT', body: { blocked: !mat.blocked } }); open(sel); loadList() } catch (e) { setError(e) }
  }

  return (
    <section>
      <div className="page-head">
        <h1>Materials <small>{creating ? 'MM01' : 'MM03'}</small></h1>
        <div className="actions">
          {canEdit && <button className="btn primary" onClick={() => { setCreating(true); setSel(null); setMat(null); setNote(null) }}>New material</button>}
        </div>
      </div>
      <ErrorBox error={error} />
      {note && <div className="alert ok">{note}</div>}
      <div className="split">
        <div className="pane-list">
          <div className="head-form">
            <input placeholder="Number, text or group code" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search materials" />
            <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Material type">
              <option value="">All types</option>
              {types.map((t) => <option key={t.code} value={t.code}>{t.code} · {t.name}</option>)}
            </select>
          </div>
          {!list ? <p className="muted">Loading…</p> : !list.length ? <p className="empty">No materials.</p> : (
            <table className="grid">
              <thead><tr><th>Number</th><th>Description</th><th>Type</th><th>Plants</th></tr></thead>
              <tbody>
                {list.map((m) => (
                  <tr key={m.code} className={(sel === m.code ? 'sel ' : '') + (m.blocked ? 'tint' : '')}>
                    <td><a href="#/materials" className="mono" onClick={(e) => { e.preventDefault(); open(m.code) }}>{m.code}</a></td>
                    <td>{m.description}{m.blocked && <span className="muted small"> · blocked</span>}</td>
                    <td className="mono">{m.material_type}</td><td className="mono small">{m.plants.join(' ')}</td>
                  </tr>))}
              </tbody>
            </table>)}
        </div>

        <div className="pane-detail">
          {creating && (
            <form className="card" onSubmit={create}>
              <h3>New material</h3>
              <div className="form-grid">
                <label className="field"><span>Material type</span>
                  <select value={form.materialType} onChange={(e) => setForm({ ...form, materialType: e.target.value })}>
                    {types.map((t) => <option key={t.code} value={t.code}>{t.code} · {t.name}</option>)}
                  </select></label>
                <div className="field"><span>Number</span><div className="muted small">next {tp?.next_number} · price control {tp?.price_control}</div></div>
                <label className="field wide"><span>Description</span>
                  <input value={form.description} maxLength={120} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
                <label className="field"><span>Material group</span>
                  <input list="mg-list" className="mono" value={form.materialGroup} onChange={(e) => setForm({ ...form, materialGroup: e.target.value.toUpperCase() })} />
                  <datalist id="mg-list">{groups.map((g) => <option key={g.code} value={g.code}>{g.name}</option>)}</datalist></label>
                <div className="field"><span>&nbsp;</span><div className="muted small">{groups.find((g) => g.code === form.materialGroup)?.name || 'pick a pair-coded group'}</div></div>
                <label className="field"><span>Base unit</span>
                  <select value={form.baseUom} onChange={(e) => setForm({ ...form, baseUom: e.target.value })}>
                    {uoms.filter((u) => !u.is_packaging).map((u) => <option key={u.code} value={u.code}>{u.code} · {u.name}</option>)}
                  </select></label>
                <label className="field"><span>HSN code</span>
                  <input className="mono" value={form.hsnCode} maxLength={8} onChange={(e) => setForm({ ...form, hsnCode: e.target.value.replace(/\D/g, '') })} /></label>
                <label className="field"><span>Net weight</span><input type="number" step="0.001" value={form.netWeight} onChange={(e) => setForm({ ...form, netWeight: e.target.value })} /></label>
                <label className="field"><span>Gross weight</span><input type="number" step="0.001" value={form.grossWeight} onChange={(e) => setForm({ ...form, grossWeight: e.target.value })} /></label>
                <label className="field"><span>Weight unit</span>
                  <select value={form.weightUom} onChange={(e) => setForm({ ...form, weightUom: e.target.value })}>
                    {uoms.filter((u) => u.dimension === 'mass').map((u) => <option key={u.code} value={u.code}>{u.code}</option>)}
                  </select></label>
                <label className="field check"><input type="checkbox" checked={form.batchManaged} onChange={(e) => setForm({ ...form, batchManaged: e.target.checked, shelfLifeDays: e.target.checked ? form.shelfLifeDays : '' })} /><span>Batch managed</span></label>
                <label className="field"><span>Shelf life (days)</span>
                  <input type="number" min={1} value={form.shelfLifeDays} disabled={!form.batchManaged} onChange={(e) => setForm({ ...form, shelfLifeDays: e.target.value })} /></label>
              </div>
              <div className="actions"><button className="btn primary" disabled={!form.description || !form.materialGroup}>Create material</button>
                <button type="button" className="btn" onClick={() => setCreating(false)}>Cancel</button></div>
            </form>
          )}

          {!creating && !sel && <p className="empty">Pick a material, or create one.</p>}
          {!creating && sel && !mat && <p className="muted">Loading…</p>}
          {!creating && mat && (
            <>
              <div className="card">
                <div className="row-between">
                  <h3><span className="mono">{mat.code}</span> {mat.description}</h3>
                  {canEdit && <button className="btn small" onClick={toggleBlock}>{mat.blocked ? 'Unblock' : 'Block'}</button>}
                </div>
                <dl className="facts">
                  <div><dt>Type</dt><dd>{mat.material_type} · {mat.type_name}</dd></div>
                  <div><dt>Material group</dt><dd><span className="mono">{mat.material_group}</span> {mat.material_group_name}</dd></div>
                  <div><dt>Base unit</dt><dd>{mat.base_uom}</dd></div>
                  <div><dt>HSN</dt><dd className="mono">{mat.hsn_code || '-'}</dd></div>
                  <div><dt>Weight</dt><dd>{mat.net_weight ? `${fmt(mat.net_weight)} net / ${fmt(mat.gross_weight)} gross ${mat.weight_uom}` : '-'}</dd></div>
                  <div><dt>Batches</dt><dd>{mat.batch_managed ? `yes${mat.shelf_life_days ? `, shelf life ${mat.shelf_life_days} days` : ''}` : 'no'}</dd></div>
                  <div><dt>Price control</dt><dd>{mat.valuated ? (mat.type_price_control === 'S' ? 'Standard price' : 'Moving average') : 'Not valuated'}</dd></div>
                  {mat.blocked && <div><dt>Status</dt><dd className="bad-text">Blocked</dd></div>}
                </dl>
              </div>

              <div className="card">
                <h3>Units</h3>
                <table className="grid">
                  <tbody>
                    <tr><td className="mono">{mat.base_uom}</td><td className="muted">base unit</td></tr>
                    {mat.uoms.map((u) => <tr key={u.alt_uom}><td className="mono">{u.alt_uom}</td><td>1 {u.alt_uom} = {fmt(u.numerator / u.denominator)} {mat.base_uom}</td></tr>)}
                  </tbody>
                </table>
                {canEdit && (
                  <form className="head-form" onSubmit={addAlt}>
                    <label className="field"><span>Unit</span>
                      <select value={alt.altUom} onChange={(e) => setAlt({ ...alt, altUom: e.target.value })}>
                        {uoms.filter((u) => u.code !== mat.base_uom).map((u) => <option key={u.code} value={u.code}>{u.code} · {u.name}</option>)}
                      </select></label>
                    <label className="field"><span>{mat.base_uom} per unit</span>
                      <input type="number" step="0.001" min="0" value={alt.numerator} onChange={(e) => setAlt({ ...alt, numerator: e.target.value })} /></label>
                    <button className="btn" disabled={!(Number(alt.numerator) > 0)}>Add unit</button>
                  </form>)}
              </div>

              <div className="card">
                <h3>Plants</h3>
                {!mat.plants.length ? <p className="empty">Not extended to any plant yet.</p> : (
                  <table className="grid">
                    <thead><tr><th>Plant</th><th>Price</th><th>Procurement</th><th>Planning</th><th>Purch. group</th><th>Storage</th></tr></thead>
                    <tbody>
                      {mat.plants.map((p) => (
                        <tr key={p.plant}>
                          <td className="mono">{p.plant} <span className="muted small">{p.plant_name}</span></td>
                          <td>{p.price_control === 'S'
                            ? (p.needs_standard_price ? <span className="bad-text">standard price missing</span> : <>S ₹{fmt(p.standard_price)} / {p.price_unit}</>)
                            : <>V ₹{fmt(p.moving_avg_price)} <span className="muted small">moving avg.</span></>}</td>
                          <td>{PROC[p.procurement]}</td>
                          <td>{MRP[p.mrp_type]}{p.mrp_type === 'VB' ? ` at ${fmt(p.reorder_point)}` : ''}</td>
                          <td className="mono">{p.purchasing_group || '-'}</td><td className="mono">{p.default_sloc || '-'}</td>
                        </tr>))}
                    </tbody>
                  </table>)}
                {canEdit && !mat.blocked && (
                  <form className="head-form ext-form" onSubmit={extend}>
                    <label className="field"><span>Plant</span>
                      <select value={ext.plant} onChange={(e) => setExt({ ...ext, plant: e.target.value })}>
                        <option value="">Choose…</option>
                        {plants.map((p) => <option key={p.code} value={p.code}>{p.code} · {p.name}</option>)}
                      </select></label>
                    <label className="field"><span>Procurement</span>
                      <select value={ext.procurement} onChange={(e) => setExt({ ...ext, procurement: e.target.value })}>
                        {Object.entries(PROC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select></label>
                    {mat.valuated && mat.type_price_control === 'S' && (
                      <label className="field"><span>Standard price ₹</span>
                        <input type="number" min="0" step="0.01" value={ext.standardPrice} onChange={(e) => setExt({ ...ext, standardPrice: e.target.value })} /></label>)}
                    <label className="field"><span>Planning</span>
                      <select value={ext.mrpType} onChange={(e) => setExt({ ...ext, mrpType: e.target.value })}>
                        {Object.entries(MRP).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select></label>
                    {ext.mrpType === 'VB' && (
                      <label className="field"><span>Reorder at</span>
                        <input type="number" min="0" value={ext.reorderPoint} onChange={(e) => setExt({ ...ext, reorderPoint: e.target.value })} /></label>)}
                    <label className="field"><span>Purch. group</span>
                      <input className="mono" maxLength={3} value={ext.purchasingGroup} onChange={(e) => setExt({ ...ext, purchasingGroup: e.target.value })} /></label>
                    <button className="btn primary" disabled={!ext.plant}>Save for plant</button>
                  </form>)}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
