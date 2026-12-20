import { useState } from 'react'
import { api } from './api'
import { applyList, ListBar, SortTh, Empty } from './listtools'
import { SevIcon, SevText, Code } from './sev'

/* Master-data governance (OX18, Governance tab), decisions of 20 Dec 2026:
   - deletion requests: the ERP MDM Manager raises them with a reason, the ERP Controller approves or rejects
   - record types and authorities: each master record type, its actions and who may do them (added incrementally)
   - retention: how long records are kept, by statute */

const STATUS = {
  pending: ['warning', 'Waiting for the ERP Controller'], approved: ['ok', 'Approved and done'], rejected: ['error', 'Rejected'],
  cancelled: ['info', 'Cancelled by the requester'], failed: ['error', 'Approved but could not be done'],
}
const ACTIONS = ['create', 'edit', 'deactivate', 'activate', 'delete']
const fmt = (t) => (t ? new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '')

const AUTH = { single: 'Single operator', second_person: 'Second person', off: 'Not allowed' }
const settingOf = (allowed, authority) => (allowed ? authority : 'off')

export function Governance({ gov, run, setPendingNote, L }) {
  const [notes, setNotes] = useState({})
  const [propose, setPropose] = useState(null)      // { type, typeName, action, from, to, reason }
  const canDecide = gov.policies.canChange
  const rq = L('gov-rq')
  const rows = applyList(gov.requests, rq.st, {
    no: (r) => r.no, type: (r) => r.record_type_name, code: (r) => r.record_code, status: (r) => (r.status === 'pending' ? 0 : 1), at: (r) => r.requested_at,
    __gap: (r) => r.status === 'pending',
  }, (r) => [r.no, r.record_type_name, r.record_code, r.reason, r.requested_by, r.decided_by, r.status, r.decision_note].join(' '))
  const decide = (r, approve) => run(async () => {
    const res = await api(`/mdm/requests/${r.id}/${approve ? 'approve' : 'reject'}`, { method: 'POST', body: { note: notes[r.id] || null } })
    setPendingNote(res.status === 'approved' ? `Request ${r.no} approved: ${r.record_code} deleted.`
      : res.status === 'failed' ? `Request ${r.no} could not be done: ${res.error}` : `Request ${r.no} rejected.`)
  }, null)
  const cancel = (r) => run(() => api(`/mdm/requests/${r.id}/cancel`, { method: 'POST' }), `Request ${r.no} cancelled.`)
  const pol = (type, action) => gov.policies.policies.find((p) => p.record_type === type && p.action === action)
  const provisional = (type, action) => gov.policies.provisional.find((p) => p.record_type === type && p.action === action)
  const submitChange = () => run(async () => {
    const to = propose.to
    const r = await api(`/mdm/policies/${propose.type}/${propose.action}`, { method: 'PUT',
      body: { allowed: to !== 'off', authority: to === 'off' ? 'single' : to, reason: propose.reason } })
    setPropose(null)
    setPendingNote(r.status === 'effective' ? `Change ${r.no} is effective: nothing needed doing first.`
      : `Change ${r.no} is provisional: the current setting stays until its follow-up actions are cleared (below).`)
  }, null)
  const clearFu = (f) => run(() => api(`/mdm/followups/${f.id}/clear`, { method: 'POST', body: { note: notes[f.id] || '' } }), 'Follow-up action cleared.')
  const withdraw = (c) => run(() => api(`/mdm/policy-changes/${c.id}/withdraw`, { method: 'POST', body: { note: notes[c.id] || null } }), `Change ${c.no} withdrawn.`)

  return (<>
    <section className="report-section">
      <h3>Deletion requests</h3>
      <p className="muted small">The ERP MDM Manager raises a deletion with a reason from the record's Delete button; the ERP Controller approves or rejects it here.
        The requester cannot decide their own request. Child entries must be rolled back before a request can be raised, and are checked again on approval.</p>
      <ListBar st={rq.st} set={rq.set} total={gov.requests.length} shown={rows.length} placeholder="Search request, record, reason, person" gaps="Waiting only" noStatus={false} />
      <table className="grid">
        <thead><tr><SortTh st={rq.st} set={rq.set} k="no" className="num">No.</SortTh><SortTh st={rq.st} set={rq.set} k="type">Record</SortTh><SortTh st={rq.st} set={rq.set} k="code">Code</SortTh>
          <th>Reason</th><SortTh st={rq.st} set={rq.set} k="at">Requested</SortTh><SortTh st={rq.st} set={rq.set} k="status">Status</SortTh><th>Decision</th><th></th></tr></thead>
        <tbody>{!rows.length && <Empty cols={8} filtered={gov.requests.length > 0} />}{rows.map((r) => {
          const [sev, label] = STATUS[r.status]
          const goesWith = (r.impact || []).filter((x) => x.effect === 'with')
          return (
            <tr key={r.id} className={r.status === 'pending' ? 'gap-row' : ''}>
              <td className="num mono">{r.no}</td><td>{r.record_type_name}</td>
              <td><Code c={r.record_code} tip={goesWith.length ? `Goes with it: ${goesWith.map((x) => `${x.n} ${x.kind}`).join(', ')}` : 'Nothing goes with it'} /></td>
              <td className="small">{r.reason}</td>
              <td className="small">{r.requested_by}<div className="muted">{fmt(r.requested_at)}</div></td>
              <td><SevText sev={sev} tip={r.error || label}>{label}</SevText></td>
              <td className="small">{r.decided_by ? <>{r.decided_by}<div className="muted">{fmt(r.decided_at)}</div>{r.decision_note && <div>{r.decision_note}</div>}</> : ''}</td>
              <td>{r.status === 'pending' && (<>
                {canDecide && !r.mine && (<div className="decide">
                  <input type="text" placeholder="Note (needed to reject)" aria-label={`Note for request ${r.no}`} value={notes[r.id] || ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                  <button className="btn small primary" onClick={() => decide(r, true)}>Approve</button>
                  <button className="btn small" disabled={!(notes[r.id] || '').trim()} onClick={() => decide(r, false)}>Reject</button>
                </div>)}
                {r.mine && <button className="link small" onClick={() => cancel(r)}>Cancel</button>}
              </>)}</td>
            </tr>)
        })}</tbody>
      </table>
    </section>

    <section className="report-section">
      <h3>Record types and authorities</h3>
      <p className="muted small">Each master-data record type with its actions and who may do them. <b>Single operator</b>: one person with the master-data right does it.
        <b> Second person</b>: the ERP MDM Manager requests and the ERP Controller approves. Creation is by a single operator; deletion needs a second person;
        changes stay single for now and will be reviewed as modules are built. Record types are added as they are built. {canDecide ? 'As ERP Controller you can propose changes; each change opens follow-up actions.' : 'Only the ERP Controller can change these.'}</p>
      {propose && (
        <div className="card edit-panel" role="dialog" aria-label="Propose an authority change">
          <div className="row-between"><h3>Change {propose.typeName} · {propose.action}: {AUTH[propose.from]} → {AUTH[propose.to]}</h3>
            <button type="button" className="link" onClick={() => setPropose(null)}>Close</button></div>
          <p className="small">{propose.to === 'second_person' ? 'Maker and checker: the authority is split. Each entity will need a requester (ERP MDM Manager) and an approver (ERP Controller), and everyone who does this alone today is listed for review.'
            : propose.to === 'single' ? 'One operator: open requests must be finished, each entity needs someone with the master-data right, and the current requesters and approvers are listed for review.'
            : 'No longer allowed: open requests must be finished, and everyone who can do it today is listed to be told.'}
            {' '}The current setting stays in force until the follow-up actions are cleared.</p>
          <label className="field wide"><span>Reason for the change (required)</span>
            <textarea rows={2} value={propose.reason} onChange={(e) => setPropose({ ...propose, reason: e.target.value })} /></label>
          <div className="actions"><button className="btn primary" disabled={propose.reason.trim().length < 5} onClick={submitChange}>Propose change</button>
            <button className="btn" onClick={() => setPropose(null)}>Cancel</button></div>
        </div>)}
      <table className="grid matrix">
        <thead><tr><th>Record type</th>{ACTIONS.map((a) => <th key={a} className="c">{a[0].toUpperCase() + a.slice(1)}</th>)}</tr></thead>
        <tbody>{gov.policies.recordTypes.map((t) => (
          <tr key={t.code}>
            <td><b>{t.name}</b><div className="muted small">{t.description}</div></td>
            {ACTIONS.map((a) => { const p = pol(t.code, a); if (!p) return <td key={a} />
              return (
                <td key={a} className="c">
                  {provisional(t.code, a) ? (
                    <SevText sev="warning" tip={`Change ${provisional(t.code, a).no} is provisional: ${AUTH[settingOf(p.allowed, p.authority)]} stays in force until its follow-up actions are cleared`}>
                      {AUTH[settingOf(p.allowed, p.authority)]} → {AUTH[settingOf(provisional(t.code, a).to_allowed, provisional(t.code, a).to_authority)]}</SevText>)
                  : canDecide ? (
                    <select aria-label={`${t.name} ${a}`} value={settingOf(p.allowed, p.authority)}
                      onChange={(e) => setPropose({ type: t.code, typeName: t.name, action: a, from: settingOf(p.allowed, p.authority), to: e.target.value, reason: '' })}>
                      <option value="single">Single operator</option><option value="second_person">Second person</option><option value="off">Not allowed</option>
                    </select>)
                    : !p.allowed ? <SevText sev="error" tip={p.note || 'Not allowed'}>Not allowed</SevText>
                    : p.authority === 'second_person' ? <SevText sev="warning" tip={`${p.perm_name}; approved by: ${p.approve_name}`}>Second person</SevText>
                    : <SevText sev="ok" tip={p.perm_name}>Single</SevText>}
                </td>)
            })}
          </tr>))}</tbody>
      </table>
    </section>

    <section className="report-section">
      <h3>Authority changes and follow-up actions</h3>
      <p className="muted small">A change to who may do what is provisional until its follow-up actions are cleared; the current setting stays in force meanwhile.
        Each change lists the people it affects. Checks marked “automatic” clear themselves once true (for example, when the roles have been given). No further change
        is accepted on a setting while it has a provisional change; other settings can change, and each becomes effective on its own.</p>
      {!gov.changes.length ? <p className="muted">No changes yet.</p> : gov.changes.map((c) => {
        const open = c.followups.filter((f) => !f.cleared).length
        const people = c.followups.filter((f) => f.kind === 'user_review')
        return (
          <div key={c.id} className={`card change-card ${c.status}`}>
            <div className="row-between">
              <h4>Change {c.no}: {c.record_type_name} · {c.action}: {AUTH[settingOf(c.from_allowed, c.from_authority)]} → {AUTH[settingOf(c.to_allowed, c.to_authority)]}</h4>
              <SevText sev={c.status === 'effective' ? 'ok' : c.status === 'withdrawn' ? 'info' : 'warning'}
                tip={c.status === 'provisional' ? `${open} follow-up action(s) open` : c.status === 'effective' ? `Effective ${fmt(c.closed_at)}` : `Withdrawn ${fmt(c.closed_at)}`}>
                {c.status === 'provisional' ? `Provisional · ${open} open` : c.status === 'effective' ? 'Effective' : 'Withdrawn'}</SevText>
            </div>
            <p className="small muted">{c.reason} · proposed by {c.requested_by}, {fmt(c.requested_at)}{c.closed_by ? ` · closed by ${c.closed_by}` : ''}</p>
            {people.length > 0 && <p className="small"><b>Impacted users:</b> {people.map((f) => f.user_name).join(', ')}</p>}
            <ul className="impact-list">{c.followups.map((f) => (
              <li key={f.id}>
                <SevIcon sev={f.cleared ? 'ok' : 'warning'} size={15} align="left" tip={f.cleared ? `Cleared${f.cleared_by ? ` by ${f.cleared_by}` : ''}: ${f.note || ''}` : (f.auto ? 'Clears itself when true' : 'The ERP Controller clears it with a note')} />
                <span className="fu-task">{f.task}{f.auto && <span className="muted small"> · automatic</span>}
                  {f.cleared && f.note && <span className="muted small"> · {f.note}</span>}</span>
                {c.status === 'provisional' && !f.cleared && !f.auto && canDecide && (
                  <span className="decide"><input type="text" placeholder="What was done" aria-label={`Note for follow-up ${f.seq} of change ${c.no}`} value={notes[f.id] || ''}
                    onChange={(e) => setNotes({ ...notes, [f.id]: e.target.value })} />
                    <button className="btn small" disabled={!(notes[f.id] || '').trim()} onClick={() => clearFu(f)}>Mark done</button></span>)}
              </li>))}</ul>
            {c.status === 'provisional' && canDecide && (
              <div className="decide"><input type="text" placeholder="Why withdraw (optional)" aria-label={`Withdraw note for change ${c.no}`} value={notes[c.id] || ''} onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })} />
                <button className="btn small" onClick={() => withdraw(c)}>Withdraw change</button>
                <button className="btn small" onClick={() => run(async () => {}, 'Re-checked.')}>Re-check</button></div>)}
          </div>)
      })}
    </section>

    <section className="report-section">
      <h3>Retention</h3>
      <p className="muted small">Records with postings are never deleted. They are kept for the longest period any applicable law requires:
        <b> {gov.retention.governing.years_after_year_end} years after the end of the financial year</b> ({gov.retention.governing.governed_by}). Archiving is planned with hosting.</p>
      <table className="grid">
        <thead><tr><th>Law</th><th>Records</th><th>Period</th><th className="num">Years</th><th>Note</th></tr></thead>
        <tbody>{gov.retention.rules.map((r) => (
          <tr key={r.code}><td>{r.statute}</td><td className="small">{r.records}</td><td className="small">{r.period}</td><td className="num">{r.years}</td>
            <td className="small">{r.note}</td></tr>))}</tbody>
      </table>
    </section>
  </>)
}
