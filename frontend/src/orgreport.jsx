import { useState } from 'react'
import { applyList, ListBar, SortTh, Empty } from './listtools'
import { SevIcon, SevText, Code, codeDefs } from './sev'

/* Organisation status report (OX18, last tab): what is missing in the organisation masters, by legal entity,
   profit centre and department. Red = gap to fix, amber = warning, green = information or fine. */

export const OBJ_LABEL = { group: 'Group', legal_entity: 'Legal entity', business_place: 'GSTIN', profit_centre: 'Profit centre', plant: 'Plant', segment: 'Segment',
  product_group: 'Product group', cost_centre: 'Cost centre', department: 'Department', catalogue_entry: 'Catalogue entry' }
const LEVELS = { 1: 'Group', 2: 'Legal entity', 3: 'GSTIN', 4: 'Plant', 5: 'Profit centre', 6: 'Cost centre', 7: 'Group lists' }
const worst = (list) => (list.some((g) => g.severity === 'error') ? 'error' : list.some((g) => g.severity === 'warning') ? 'warning' : list.length ? 'info' : 'ok')

/* Top-down structure: group > legal entities > GSTINs > plants > profit centres, each with its own checks */
function StructureTree({ d, issues }) {
  const of = (object, code) => issues.filter((g) => g.object === object && g.code === code)
  const Node = ({ object, code, label, sub, active = true, children }) => {
    const list = of(object, code); const sev = worst(list)
    const tip = list.length ? list.map((g) => `${g.severity === 'error' ? 'Gap' : g.severity === 'warning' ? 'Warning' : 'Info'}: ${g.issue}`).join(' · ') : 'Complete'
    return (
      <li className={active ? '' : 'tint'}>
        <span className="node"><SevIcon sev={sev} size={15} tip={tip} align="left" /><span className="node-kind">{OBJ_LABEL[object]}</span> <b className="mono">{code}</b> {label && <span className="muted small">{label}</span>}
          {sub && <span className="node-sub">{sub}</span>}{!active && <span className="status off">Inactive</span>}
          {list.length > 0 && <span className="node-issues">{list.map((g, i) => <span key={i} className={`sev-${g.severity}-text`}>{g.issue}</span>)}</span>}</span>
        {children && <ul>{children}</ul>}
      </li>)
  }
  const ccCount = (pc) => d.costCentres.filter((c) => c.profit_centre === pc && c.active).length
  return (
    <ul className="tree">
      <Node object="group" code={d.group.code} label={d.group.name} sub={`${d.legalEntities.filter((e) => e.active).length} legal entities`}>
        {d.legalEntities.map((e) => (
          <Node key={e.code} object="legal_entity" code={e.code} label={e.name} active={e.active}
                sub={`${d.businessPlaces.filter((b) => b.le === e.code).length} GSTINs · ${d.plants.filter((p) => p.le === e.code).length} plants`}>
            {d.businessPlaces.filter((b) => b.le === e.code).map((b) => (
              <Node key={b.code} object="business_place" code={b.code} label={b.gstin} active={b.active}>
                {d.plants.filter((p) => p.business_place === b.code).map((p) => (
                  <Node key={p.code} object="plant" code={p.code} label={p.name} active={p.active}
                        sub={`${p.function} · departments ${(p.departments || []).join('') || 'none'}`}>
                    {d.profitCentres.filter((pc) => pc.plant === p.code).map((pc) => (
                      <Node key={pc.code} object="profit_centre" code={pc.code} label={pc.name} active={pc.active}
                            sub={`${pc.is_primary ? 'primary · ' : ''}${ccCount(pc.code)} active cost centres`} />))}
                  </Node>))}
              </Node>))}
          </Node>))}
      </Node>
    </ul>)
}
const COVERAGE_STATUS = {
  ok: ['ok', 'Covered', 'Has at least one active cost centre'],
  none: ['error', 'No cost centre', 'No cost centre at all: expense and income cannot be posted to this profit centre'],
  only_inactive: ['error', 'Only inactive cost centres', 'All its cost centres are inactive: expense and income cannot be posted to it'],
  inactive: ['info', 'Profit centre inactive', 'Inactive profit centres are not checked'],
}
const SEV_ORDER = { error: 0, warning: 1, info: 2 }
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 100)

function Tile({ sev, value, label, tip, bar }) {
  return (
    <div className={`tile ${sev === 'error' ? 'bad' : sev === 'warning' ? 'warn' : 'good'}`}>
      <div className="tile-head"><SevIcon sev={sev} tip={tip} align="left" /><span className="tile-num">{value}</span></div>
      <div className="small">{label}</div>
      {bar != null && <div className={`bar ${bar < 100 ? 'bad' : ''}`}><span style={{ width: `${bar}%` }} /></div>}
    </div>
  )
}

export function StatusReport({ d, cat, gaps, canEdit, openSuggestions, L, onRefresh }) {
  const def = codeDefs(d, cat)
  const [sevFilter, setSevFilter] = useState('')
  const pcOf = (code) => d.profitCentres.find((p) => p.code === code)
  const leOf = (g) => {
    if (g.object === 'profit_centre') return pcOf(g.code)?.le
    if (g.object === 'plant') return d.plants.find((p) => p.code === g.code)?.le
    if (g.object === 'cost_centre') return pcOf(d.costCentres.find((c) => c.code === g.code)?.profit_centre)?.le
    if (g.object === 'department') return (g.issue.match(/^Given to (\S+)/) || [])[1]
    if (g.object === 'legal_entity') return g.code
    if (g.object === 'business_place') return d.businessPlaces.find((b) => b.code === g.code)?.le
    return null
  }
  const codeTip = (g) => ({ legal_entity: def.le, business_place: def.bp, plant: def.plant, profit_centre: def.pc, cost_centre: def.cc,
    segment: def.seg, product_group: def.pg, department: def.dept, catalogue_entry: def.entry }[g.object] || (() => null))(g.code)
  const issues = gaps.gaps.map((g) => ({ ...g, le: leOf(g) || '' }))
  const count = (sev, le) => issues.filter((g) => g.severity === sev && (le == null || g.le === le)).length
  const nErr = count('error'), nWarn = count('warning'), nInfo = count('info')

  const activePcs = gaps.coverage.filter((c) => c.active)
  const covered = activePcs.filter((c) => c.status === 'ok').length
  const ticked = gaps.plantDepartments.filter((x) => x.plant_active && x.ticked && x.department_active)   // per plant: any of its profit centres
  const tickedCovered = ticked.filter((x) => x.cc_active > 0).length
  const defined = [...d.segments, ...d.costCentres, ...d.departments].filter((x) => x.active)
  const definedOk = defined.filter((x) => (x.description || '').trim()).length
  const matrixLetters = [...new Set(gaps.departments.map((x) => x.letter))].sort((a, b) =>
    (d.departments.findIndex((x) => x.letter === a) - d.departments.findIndex((x) => x.letter === b)))

  const csv = () => {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const lines = [['Severity', 'Level', 'Object', 'Code', 'Legal entity', 'What is missing', 'How to fix'].map(q).join(',')]
      .concat(issues.map((g) => [g.severity, LEVELS[g.level], OBJ_LABEL[g.object] || g.object, g.code, g.le, g.issue, g.fix].map(q).join(',')))
    const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv' }))
    const a = document.createElement('a'); a.href = url; a.download = `org-status-${gaps.asOf.slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(url)
  }

  /* lists with search / sort */
  const cov = L('gaps-cov'); const issuesL = L('gaps-issues'); const use = L('gaps-use')
  const covRows = applyList(gaps.coverage, cov.st, {
    pc: (c) => c.profit_centre, plant: (c) => c.plant, le: (c) => c.le, cc: (c) => c.cc_active,
    status: (c) => ({ none: 0, only_inactive: 1, ok: 2, inactive: 3 })[c.status] - (c.departments_gap.length ? 0.5 : 0),
    __gap: (c) => c.status === 'none' || c.status === 'only_inactive' || c.departments_gap.length > 0,
  }, (c) => [c.profit_centre, c.name, c.plant, c.le, COVERAGE_STATUS[c.status][1], c.departments_gap.join(' ')].join(' '))
  const issueRows = applyList(issues.filter((g) => !sevFilter || g.severity === sevFilter), issuesL.st, {
    sev: (g) => SEV_ORDER[g.severity], level: (g) => g.level * 10 + SEV_ORDER[g.severity], object: (g) => OBJ_LABEL[g.object], code: (g) => g.code, le: (g) => g.le, issue: (g) => g.issue,
  }, (g) => [g.severity, OBJ_LABEL[g.object], g.code, g.le, g.issue, g.fix].join(' '))
  const useRows = applyList(gaps.usage, use.st, {
    letter: (u) => u.letter, name: (u) => u.name, plants: (u) => u.plants, ccs: (u) => u.cost_centres, active: (u) => (u.active ? 0 : 1),
  }, (u) => [u.letter, u.name, u.legal_entities.join(' '), u.unused_by.join(' ')].join(' '))

  const cell = (pc, letter) => {
    const x = gaps.departments.find((r) => r.profit_centre === pc.profit_centre && r.letter === letter)
    if (!x) return <span className="dot" title="Not ticked on the plant">·</span>
    if (x.cc_active > 0 && x.ticked) return <><SevIcon sev="ok" size={15} tip={`${x.cc_active} active cost centre${x.cc_active > 1 ? 's' : ''} for ${letter} (${x.department})`} /><span className="cnt">{x.cc_active}</span></>
    if (x.cc_active > 0) return <><SevIcon sev="warning" size={15} tip={`${x.cc_active} cost centre${x.cc_active > 1 ? 's' : ''} for ${letter} (${x.department}), but the department is not ticked on plant ${x.plant}: tick it so suggestions and checks include it`} /><span className="cnt">{x.cc_active}</span></>
    if (!pc.active) return <SevIcon sev="info" size={15} tip="Profit centre inactive: not checked" />
    if (x.plant_cc_active > 0) return <span className="dot" title={`Covered at plant ${x.plant} by another of its profit centres`}>·</span>
    if (!x.department_active) return <SevIcon sev="info" size={15} tip={`${letter} (${x.department}) is inactive: no cost centre needed while it stays inactive`} />
    if (!x.is_primary) return <span className="dot" title={`Gap shown on the plant's primary profit centre`}>·</span>
    return <SevIcon sev="error" size={15} tip={`${letter} (${x.department}) is ticked on plant ${x.plant} but none of its profit centres has an active cost centre${x.cc_inactive ? ` (${x.cc_inactive} inactive here)` : ''}`} />
  }

  return (<>
    <div className="report-head">
      <h2>Organisation status report</h2>
      <span className="muted small">as of {new Date(gaps.asOf).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span>
      <span className="spacer" />
      <span className="no-print">
        <button className="btn small" onClick={onRefresh}>Refresh</button>{' '}
        <button className="btn small" onClick={csv}>Download issues (CSV)</button>{' '}
        <button className="btn small" onClick={() => window.print()}>Print</button>
      </span>
    </div>
    <div className="legend">
      <SevText sev="error">Gap: must be fixed, postings or checks depend on it</SevText>
      <SevText sev="warning">Warning: should be fixed, nothing is blocked</SevText>
      <SevText sev="info">Information: nothing to do now</SevText>
      <span className="muted">Hover over or tab to a mark for details.</span>
    </div>

    <div className="report-tiles">
      <Tile sev={nErr ? 'error' : 'ok'} value={nErr} label={nErr === 1 ? 'gap to fix' : 'gaps to fix'} tip="Missing items that stop postings or checks from working" />
      <Tile sev={nWarn ? 'warning' : 'ok'} value={nWarn} label={nWarn === 1 ? 'warning' : 'warnings'} tip="Should be fixed; nothing is blocked" />
      <Tile sev="info" value={nInfo} label="information" tip="For your attention only" />
      <Tile sev={covered === activePcs.length ? 'ok' : 'error'} value={`${covered} / ${activePcs.length}`} label="active profit centres with a cost centre"
            tip="Every active profit centre needs at least one active cost centre" bar={pct(covered, activePcs.length)} />
      <Tile sev={tickedCovered === ticked.length ? 'ok' : 'error'} value={`${tickedCovered} / ${ticked.length}`} label="ticked plant departments with a cost centre"
            tip="Each active department ticked on a plant needs an active cost centre in one of that plant's profit centres" bar={pct(tickedCovered, ticked.length)} />
      <Tile sev={definedOk === defined.length ? 'ok' : 'warning'} value={`${pct(definedOk, defined.length)}%`} label="definitions filled in"
            tip="Segments, product groups, departments and cost centres with a written definition" bar={pct(definedOk, defined.length)} />
    </div>

    <section className="report-section">
      <h3>Structure, top down</h3>
      <p className="muted small">Group, then each legal entity, its GSTINs, the plants under each GSTIN and the profit centres of each plant. A mark sums up the checks on that level; what is missing is written beside it.</p>
      <StructureTree d={d} issues={issues} />
    </section>

    <section className="report-section">
      <h3>By legal entity</h3>
      <table className="grid">
        <thead><tr><th>Legal entity</th><th className="num">Plants</th><th className="num">Profit centres</th><th className="num">Active cost centres</th>
          <th className="num">Departments available</th><th className="num">Gaps</th><th className="num">Warnings</th><th className="num">Information</th><th>Status</th></tr></thead>
        <tbody>{d.legalEntities.map((e) => {
          const pcs = d.profitCentres.filter((p) => p.le === e.code)
          const ccs = d.costCentres.filter((c) => c.active && pcs.some((p) => p.code === c.profit_centre)).length
          const ge = count('error', e.code), gw = count('warning', e.code), gi = count('info', e.code)
          return (
            <tr key={e.code} className={!e.active ? 'tint' : ''}>
              <td><b>{e.code}</b> <span className="muted small">{e.name}</span></td>
              <td className="num">{d.plants.filter((p) => p.le === e.code && p.active).length}</td><td className="num">{pcs.filter((p) => p.active).length}</td>
              <td className="num">{ccs}</td><td className="num">{d.departments.filter((x) => x.active && x.legal_entities.includes(e.code)).length}</td>
              <td className="num">{ge || ''}</td><td className="num">{gw || ''}</td><td className="num">{gi || ''}</td>
              <td>{ge ? <SevText sev="error" tip={`${ge} gap${ge > 1 ? 's' : ''} at ${e.code}`}>Gaps</SevText>
                : gw ? <SevText sev="warning" tip={`${gw} warning${gw > 1 ? 's' : ''} at ${e.code}`}>Warnings</SevText>
                : <SevText sev="ok" tip={`No gaps or warnings at ${e.code}`}>Complete</SevText>}</td>
            </tr>)
        })}</tbody>
      </table>
    </section>

    <section className="report-section">
      <h3>Departments by profit centre</h3>
      <p className="muted small">One row per profit centre, one column per department used. Green with a count: covered here. Red (on the plant's primary profit centre): ticked on the plant and no profit centre of the plant has an active cost centre for it.
        Amber: cost centres exist but the department is not ticked on the plant. Green without a count: the department is inactive. A dot: not ticked.</p>
      <table className="grid matrix">
        <thead><tr><th>Profit centre</th><th>Plant</th>{matrixLetters.map((l) => <th key={l} className="c"><Code c={l} tip={def.dept(l)} /></th>)}</tr></thead>
        <tbody>{gaps.coverage.map((c) => (
          <tr key={c.profit_centre} className={!c.active ? 'tint' : ''}>
            <td><span className="mono"><b>{c.profit_centre}</b></span> <span className="muted small">{c.name}</span></td><td><Code c={c.plant} tip={def.plant(c.plant)} /></td>
            {matrixLetters.map((l) => <td key={l} className="c">{cell(c, l)}</td>)}
          </tr>))}</tbody>
      </table>
    </section>

    <section className="report-section">
      <h3>Cost centre coverage by profit centre</h3>
      <ListBar st={cov.st} set={cov.set} total={gaps.coverage.length} shown={covRows.length} placeholder="Search profit centre, plant, status" gaps="Gaps only" noStatus={false} />
      <table className="grid">
        <thead><tr><SortTh st={cov.st} set={cov.set} k="pc">Profit centre</SortTh><SortTh st={cov.st} set={cov.set} k="plant">Plant</SortTh><SortTh st={cov.st} set={cov.set} k="le">LE</SortTh>
          <SortTh st={cov.st} set={cov.set} k="cc" className="num">Active cost centres</SortTh><th className="num">Inactive</th><th>Departments covered</th><th>Departments without one</th>
          <SortTh st={cov.st} set={cov.set} k="status">Status</SortTh><th></th></tr></thead>
        <tbody>{!covRows.length && <Empty cols={9} filtered />}{covRows.map((c) => {
          const [sev, label, tip] = COVERAGE_STATUS[c.status]
          const deptGap = c.status === 'ok' && c.departments_gap.length > 0
          return (
            <tr key={c.profit_centre} className={sev === 'error' || deptGap ? 'gap-row' : !c.active ? 'tint' : ''}>
              <td><span className="mono"><b>{c.profit_centre}</b></span> <span className="muted small">{c.name}</span></td><td><Code c={c.plant} tip={def.plant(c.plant)} /></td><td><Code c={c.le} tip={def.le(c.le)} /></td>
              <td className="num">{c.cc_active}</td><td className="num">{c.cc_inactive || ''}</td>
              <td>{c.departments_covered.map((l) => <Code key={l} chip c={l} tip={def.dept(l)} />)}</td>
              <td>{c.departments_gap.map((l) => <Code key={l} chip className="bad-chip" c={l} tip={`${def.dept(l)} · active, no cost centre at this plant`} />)}
                {c.departments_info.map((l) => <Code key={l} chip c={l} tip={`${def.dept(l)} · inactive department`} />)}
                {!c.departments_open.length && <span className="muted small">none</span>}</td>
              <td>{deptGap ? <SevText sev="error" tip={`Departments ${c.departments_gap.join(', ')} are ticked on plant ${c.plant} but have no active cost centre`}>Departments open</SevText>
                : <SevText sev={sev} tip={tip}>{label}</SevText>}</td>
              <td>{canEdit && c.active && (sev === 'error' || c.departments_open.length > 0) && <button className="link small" onClick={() => openSuggestions(c.plant, c.profit_centre)}>Suggest cost centres</button>}</td>
            </tr>)
        })}</tbody>
      </table>
    </section>

    <section className="report-section">
      <h3>Department usage</h3>
      <p className="muted small">Which legal entities the group gave each department, how many plants tick it and how many active cost centres it has.</p>
      <ListBar st={use.st} set={use.set} total={gaps.usage.length} shown={useRows.length} placeholder="Search letter, name, entity" />
      <table className="grid">
        <thead><tr><SortTh st={use.st} set={use.set} k="letter">Letter</SortTh><SortTh st={use.st} set={use.set} k="name">Department</SortTh><th>Given to</th>
          <SortTh st={use.st} set={use.set} k="plants" className="num">Plants</SortTh><SortTh st={use.st} set={use.set} k="ccs" className="num">Active cost centres</SortTh><th>Not used by</th><SortTh st={use.st} set={use.set} k="active">Status</SortTh></tr></thead>
        <tbody>{!useRows.length && <Empty cols={7} filtered />}{useRows.map((u) => (
          <tr key={u.letter} className={!u.active ? 'tint' : ''}>
            <td className="mono"><b>{u.letter}</b></td><td>{u.name}</td><td>{u.legal_entities.length ? u.legal_entities.map((x) => <Code key={x} chip c={x} tip={def.le(x)} />) : <span className="muted">none</span>}</td>
            <td className="num">{u.plants}</td><td className="num">{u.cost_centres}</td>
            <td>{u.active && u.unused_by.length ? <SevText sev="info" tip={`Given to ${u.unused_by.join(', ')} but no plant there ticks it`}>{u.unused_by.join(', ')}</SevText> : <span className="muted small">-</span>}</td>
            <td>{u.active ? <span className="status on">Active</span> : <span className="status off">Inactive</span>}</td>
          </tr>))}</tbody>
      </table>
    </section>

    <section className="report-section">
      <h3>All issues</h3>
      <div className="list-bar">
        <span className="sev-chips" role="group" aria-label="Severity">
          {[['', 'All', null, issues.length], ['error', 'Gaps', 'error', nErr], ['warning', 'Warnings', 'warning', nWarn], ['info', 'Information', 'info', nInfo]].map(([k, l, sev, n]) => (
            <button key={k} className={`sev-chip ${sevFilter === k ? 'on' : ''}`} aria-pressed={sevFilter === k} onClick={() => setSevFilter(k)}>
              {sev && <SevIcon sev={sev} size={14} tip={l} />}{l} ({n})</button>))}
        </span>
      </div>
      <ListBar st={issuesL.st} set={issuesL.set} total={issues.length} shown={issueRows.length} placeholder="Search object, code, entity, text" noStatus />
      {!issues.length ? <div className="alert ok">Nothing to report: no gaps, warnings or information.</div> : (
        <table className="grid">
          <thead><tr><SortTh st={issuesL.st} set={issuesL.set} k="sev">Severity</SortTh><SortTh st={issuesL.st} set={issuesL.set} k="level">Level</SortTh><SortTh st={issuesL.st} set={issuesL.set} k="object">Object</SortTh><SortTh st={issuesL.st} set={issuesL.set} k="code">Code</SortTh>
            <SortTh st={issuesL.st} set={issuesL.set} k="le">LE</SortTh><SortTh st={issuesL.st} set={issuesL.set} k="issue">What is missing</SortTh><th>How to fix</th><th></th></tr></thead>
          <tbody>{!issueRows.length && <Empty cols={8} filtered />}{issueRows.map((g, i) => {
            const cv = g.object === 'profit_centre' && gaps.coverage.find((c) => c.profit_centre === g.code)
            return (
              <tr key={g.object + g.code + g.issue + i}>
                <td><SevText sev={g.severity} tip={g.fix}>{g.severity === 'error' ? 'Gap' : g.severity === 'warning' ? 'Warning' : 'Information'}</SevText></td>
                <td className="small">{g.level}. {LEVELS[g.level]}</td><td>{OBJ_LABEL[g.object] || g.object}</td><td><Code c={g.code} tip={codeTip(g)} /></td><td><Code c={g.le} tip={def.le(g.le)} /></td><td>{g.issue}</td><td className="small">{g.fix}</td>
                <td>{canEdit && g.severity === 'error' && (cv ? <button className="link small" onClick={() => openSuggestions(cv.plant, cv.profit_centre)}>Suggest cost centres</button>
                  : g.object === 'plant' && /^Department/.test(g.issue) ? <button className="link small" onClick={() => openSuggestions(g.code)}>Suggest cost centres</button> : null)}</td>
              </tr>)
          })}</tbody>
        </table>)}
    </section>
  </>)
}
