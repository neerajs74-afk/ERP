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
