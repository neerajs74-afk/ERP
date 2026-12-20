/* List search, filter and sort, shared by the master-data screens. */

/* ------------------------------------------------ list search, filter and sort (every OX18 list) */
const cmpVal = (a, b) => (a == null || a === '' ? 1 : b == null || b === '' ? -1
  : typeof a === 'number' && typeof b === 'number' ? a - b
  : String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' }))
// cols: { key: row => value } used for sorting; text: row => searchable text
export function applyList(rows, st = {}, cols = {}, text = () => '') {
  let out = rows
  if (st.status === 'active') out = out.filter((r) => r.active)
  if (st.status === 'inactive') out = out.filter((r) => !r.active)
  if (st.status === 'gaps' && cols.__gap) out = out.filter(cols.__gap)
  const words = (st.q || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length) out = out.filter((r) => { const t = text(r).toLowerCase(); return words.every((w) => t.includes(w)) })
  if (st.sort && cols[st.sort[0]]) { const [k, dir] = st.sort; out = [...out].sort((a, b) => cmpVal(cols[k](a), cols[k](b)) * dir || 0) }
  return out
}
export function ListBar({ st, set, total, shown, placeholder, gaps, noStatus }) {
  return (
    <div className="list-bar">
      <input type="search" className="list-search" placeholder={placeholder || 'Search'} aria-label="Search the list" value={st.q || ''} onChange={(e) => set({ q: e.target.value })} />
      {!noStatus && <select aria-label="Show" value={st.status || ''} onChange={(e) => set({ status: e.target.value })}>
        <option value="">All</option><option value="active">Active only</option><option value="inactive">Inactive only</option>
        {gaps && <option value="gaps">{gaps}</option>}
      </select>}
      <span className="muted small">{shown === total ? `${total} shown` : `${shown} of ${total} shown`}</span>
      {(st.q || st.status || st.sort) && <button className="link small" onClick={() => set({ q: '', status: '', sort: null })}>Clear</button>}
    </div>
  )
}
export function SortTh({ st, set, k, children, className }) {
  const on = st.sort?.[0] === k ? st.sort[1] : 0
  const next = on === 1 ? [k, -1] : on === -1 ? null : [k, 1]
  return (
    <th className={className} aria-sort={on === 1 ? 'ascending' : on === -1 ? 'descending' : 'none'}>
      <button className="th-sort" onClick={() => set({ sort: next })} title="Sort">{children}<span className="sort-mark">{on === 1 ? '▲' : on === -1 ? '▼' : '↕'}</span></button>
    </th>
  )
}
export const Empty = ({ cols, filtered }) => <tr><td colSpan={cols} className="empty">{filtered ? 'Nothing matches the search or filter.' : 'None yet.'}</td></tr>
