/* Severity marks used across the screens: red and amber triangles, green circle, each with a "?" that shows
   the explanation on hover or keyboard focus.
     error   red triangle    a gap: something the system needs before it can work properly
     warning amber triangle  should be fixed, but nothing is blocked
     info    green circle    information only, nothing to do now
     ok      green circle    checked and fine                                                        */
export const SEVERITY = {
  error: { label: 'Gap', shape: 'tri' },
  warning: { label: 'Warning', shape: 'tri' },
  info: { label: 'Information', shape: 'round' },
  ok: { label: 'OK', shape: 'round' },
}

export function SevIcon({ sev = 'info', tip, label, size = 18, align }) {
  const s = SEVERITY[sev] || SEVERITY.info
  const text = tip ? `${label || s.label}: ${tip}` : (label || s.label)
  return (
    <span className={`sev sev-${sev}${align ? ` tip-${align}` : ''}`} tabIndex={0} role="img" aria-label={text} data-tip={text}>
      <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
        {s.shape === 'tri'
          ? <path d="M10 1.6 19 17.8H1z" className="sev-shape" strokeLinejoin="round" />
          : <circle cx="10" cy="10" r="8.6" className="sev-shape" />}
        <text x="10" y={s.shape === 'tri' ? 15.6 : 14.2} textAnchor="middle" className="sev-q">?</text>
      </svg>
    </span>
  )
}

/* A severity mark followed by its text, for tables and banners. */
export const SevText = ({ sev, tip, children }) => <span className="sev-text"><SevIcon sev={sev} tip={tip} />{children}</span>

/* Standing rule: a code shown on its own carries a "?" that gives its short definition on hover or focus. */
export function Code({ c, tip, chip, className = '' }) {
  if (c == null || c === '') return null
  const body = <span className="mono">{c}</span>
  if (!tip) return chip ? <span className={`chip ${className}`}>{body}</span> : body
  return (
    <span className={`code-tip ${chip ? 'chip' : ''} ${className}`}>
      {body}
      <span className="sev sev-code" tabIndex={0} role="img" aria-label={`${c}: ${tip}`} data-tip={`${c}: ${tip}`}>?</span>
    </span>
  )
}

/* Definitions for every organisation code, built from the details the screen already has. */
export function codeDefs(d, cat) {
  const by = (list, key = 'code') => Object.fromEntries((list || []).map((x) => [x[key], x]))
  const le = by(d?.legalEntities), bp = by(d?.businessPlaces), pl = by(d?.plants), pc = by(d?.profitCentres), cc = by(d?.costCentres)
  const seg = by((d?.segments || []).filter((s) => s.kind === 'unit')), pg = by((d?.segments || []).filter((s) => s.kind === 'product'))
  const dept = by(d?.departments || cat?.departments, 'letter')
  const entry = Object.fromEntries((cat?.templates || []).map((t) => [t.letter + t.num, t]))
  const fns = { ROF: 'Refinery', COF: 'Crushing (oil mill)', PPL: 'Pre-processing', PKG: 'Packaging', CNF: 'Carrying & forwarding', TRD: 'Trading', ISD: 'Input service distributor', HOF: 'Head office' }
  const join = (...a) => a.filter(Boolean).join(' · ')
  return {
    le: (c) => le[c] && join(le[c].name, le[c].active === false && 'inactive'),
    bp: (c) => bp[c] && join(`GSTIN ${bp[c].gstin}`, bp[c].name, bp[c].active === false && 'inactive'),
    plant: (c) => pl[c] && join(pl[c].name, fns[pl[c].function], pl[c].active === false && 'inactive'),
    pc: (c) => pc[c] && join(pc[c].name, pc[c].is_primary && 'primary profit centre', pc[c].active === false && 'inactive'),
    cc: (c) => cc[c] && join(cc[c].name, cc[c].description, cc[c].active === false && 'inactive'),
    seg: (c) => seg[c] && join(`Segment: ${seg[c].name}`, seg[c].description),
    pg: (c) => pg[c] && join(`Product group: ${pg[c].name}`, pg[c].description),
    dept: (c) => dept[c] && join(`Department: ${dept[c].name}`, dept[c].description, dept[c].active === false && 'inactive'),
    entry: (c) => entry[c] && join(entry[c].name, entry[c].description),
    fn: (c) => fns[c],
  }
}
