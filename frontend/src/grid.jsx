import { useRef, useState } from 'react'

/* Every data table offers CSV, Excel and PDF downloads by default (decision 20 Dec 2026). A table can be switched off
   with exportable={false}, or by name in EXPORT_OFF once reviewed. Downloads hold what the table shows at that moment:
   the rows left after search and filters, in the current sort order, without buttons and input boxes. */
export const EXPORT_OFF = new Set([])           // table names (as in the download file name) reviewed and switched off

export function Grid({ className = '', name, exportable = true, children, ...rest }) {
  const ref = useRef(null)
  return (
    <div className="grid-wrap">
      {exportable && <ExportBar tableRef={ref} name={name} />}
      <table ref={ref} className={`grid ${className}`.trim()} {...rest}>{children}</table>
    </div>
  )
}

function ExportBar({ tableRef, name }) {
  const [busy, setBusy] = useState(null)
  const [err, setErr] = useState(null)
  const go = async (kind) => {
    const t = tableRef.current
    if (!t) return
    const title = name || titleOf(t)
    if (EXPORT_OFF.has(title)) return
    setBusy(kind); setErr(null)
    try {
      const data = readTable(t)
      const file = `${slug(title)}-${stamp()}`
      if (kind === 'csv') save(new Blob([toCsv(data)], { type: 'text/csv;charset=utf-8' }), `${file}.csv`)
      if (kind === 'xlsx') save(await toXlsx(data, title), `${file}.xlsx`)
      if (kind === 'pdf') save(await toPdf(data, title), `${file}.pdf`)
    } catch (e) { setErr(String(e?.message || e)) } finally { setBusy(null) }
  }
  return (
    <div className="export-bar no-print" aria-label="Download this table">
      <span className="muted">Download</span>
      {[['csv', 'CSV'], ['xlsx', 'Excel'], ['pdf', 'PDF']].map(([k, l]) => (
        <button key={k} type="button" className="link small" disabled={!!busy} onClick={() => go(k)}>{busy === k ? '…' : l}</button>))}
      {err && <span className="sev-error-text small">Download failed: {err}</span>}
    </div>
  )
}

/* ------------------------------------------------------------ reading what the table shows */
const ARROWS = /[↕↑↓▲▼⇅]/g
function cellText(cell, isHead = false) {
  const c = cell.cloneNode(true)
  const sel = [...cell.querySelectorAll('select')], inp = [...cell.querySelectorAll('input, textarea')]
  c.querySelectorAll('select').forEach((x, i) => x.replaceWith(document.createTextNode(sel[i]?.selectedOptions?.[0]?.text ?? '')))
  c.querySelectorAll('input, textarea').forEach((x, i) => {
    const o = inp[i], type = o?.getAttribute('type')
    x.replaceWith(document.createTextNode(type === 'checkbox' || type === 'radio' ? (o.checked ? 'Yes' : '') : ''))
  })
  c.querySelectorAll(isHead ? 'svg, .no-export' : 'svg, button, .no-export, .export-bar').forEach((x) => x.remove())
  // keep separate lines apart: list items with "; ", a name and its description below with " — "
  // several tags or codes in one cell (chips, severity boxes) are listed with "; "
  c.querySelectorAll('.chip, .sev-box, .sev-code').forEach((x) => {
    const prev = x.previousElementSibling
    if (prev && prev.matches('.chip, .sev-box, .sev-code')) x.before(document.createTextNode('; '))
  })
  c.querySelectorAll('li').forEach((x) => { if (x.previousElementSibling) x.before(document.createTextNode('; ')) })
  c.querySelectorAll('div, p, br').forEach((x) => { if (x.previousSibling && x.previousSibling.textContent.trim()) x.before(document.createTextNode(' — ')) })
  return c.textContent.replace(ARROWS, '').replace(/\s+/g, ' ').replace(/\s+;/g, ';').replace(/^\s*(—|;)\s*/, '').replace(/\s*(—|;)\s*$/, '').trim()
}
function expand(row) {
  const out = []
  for (const cell of row.cells) for (let i = 0; i < (cell.colSpan || 1); i++) out.push(i === 0 ? cell : null)
  return out
}
export function readTable(t) {
  const head = [...t.querySelectorAll(':scope > thead > tr')]
  const headRow = head.length ? expand(head[head.length - 1]).map((c) => (c ? cellText(c, true) : '')) : []
  const bodyRows = [...t.querySelectorAll(':scope > tbody > tr')].filter((r) => !(r.cells.length === 1 && r.cells[0].colSpan > 1))
  const rows = bodyRows.map((r) => expand(r).map((c) => (c ? { v: cellText(c), num: c.classList.contains('num') } : { v: '', num: false })))
  const width = Math.max(headRow.length, ...rows.map((r) => r.length), 0)
  const keep = [...Array(width).keys()].filter((i) => (headRow[i] || '') !== '' || rows.some((r) => (r[i]?.v || '') !== ''))
  return {
    header: keep.map((i) => headRow[i] || ''),
    rows: rows.map((r) => keep.map((i) => r[i] || { v: '', num: false })),
  }
}
function titleOf(t) {
  let el = t.closest('.grid-wrap') || t
  for (let depth = 0; el && depth < 3; depth++, el = el.parentElement) {
    for (let s = el.previousElementSibling; s; s = s.previousElementSibling) {
      const h = s.matches('h3,h4') ? s : s.querySelector?.('h3,h4')
      if (h && h.textContent.trim()) return h.textContent.trim()
    }
  }
  const tab = document.querySelector('[role=tab][aria-selected=true]')?.textContent.replace(/\d+$/, '').trim()
  return tab || document.querySelector('main h2, h2')?.textContent.trim() || 'Table'
}
const slug = (s) => s.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 60) || 'table'
const stamp = () => new Date().toISOString().slice(0, 10)
const asNumber = (c) => (c.num && /^-?[\d,]+(\.\d+)?$/.test(c.v) ? Number(c.v.replace(/,/g, '')) : null)
function save(blob, file) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = file; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

/* ------------------------------------------------------------ CSV (UTF-8 with BOM so Excel reads it right) */
export function toCsv({ header, rows }) {
  const esc = (v, isNum) => {
    let s = String(v ?? '')
    if (!isNum && /^[=+\-@\t\r]/.test(s)) s = `'${s}`              // a spreadsheet must not run it as a formula
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = [header.map((h) => esc(h, false)).join(','), ...rows.map((r) => r.map((c) => esc(c.v, asNumber(c) !== null)).join(','))]
  return '\ufeff' + lines.join('\r\n') + '\r\n'
}

/* ------------------------------------------------------------ Excel (.xlsx written directly, header bold and frozen) */
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
const colName = (i) => { let s = ''; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s }
async function toXlsx({ header, rows }, title) {
  const { zipSync, strToU8 } = await import('fflate')
  const cell = (r, i, v, style, number) => (number !== null && number !== undefined
    ? `<c r="${colName(i)}${r}"${style ? ` s="${style}"` : ''}><v>${number}</v></c>`
    : `<c r="${colName(i)}${r}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${xml(v)}</t></is></c>`)
  const widths = header.map((h, i) => Math.min(60, Math.max(8, h.length + 2, ...rows.map((r) => (r[i]?.v || '').length + 1))))
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>
<row r="1">${header.map((h, i) => cell(1, i, h, 1, null)).join('')}</row>
${rows.map((r, n) => `<row r="${n + 2}">${r.map((c, i) => cell(n + 2, i, c.v, 0, asNumber(c))).join('')}</row>`).join('\n')}
</sheetData>
${rows.length ? `<autoFilter ref="A1:${colName(Math.max(header.length - 1, 0))}${rows.length + 1}"/>` : ''}
</worksheet>`
  const sheetName = xml(title.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31) || 'Sheet1')
  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets>${rows.length ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${sheetName.replace(/'/g, "''")}'!$A$1:$${colName(Math.max(header.length - 1, 0))}$${rows.length + 1}</definedName></definedNames>` : ''}</workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF2F7"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    'xl/worksheets/sheet1.xml': sheet,
  }
  const zipped = zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])))
  return new Blob([zipped], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

/* ------------------------------------------------------------ PDF (A4, landscape for wide tables) */
// the built-in PDF font covers Western characters only; others are spelled out or replaced
const PDF_MAP = { '→': '->', '←': '<-', '★': '*', '₹': 'Rs ', '✓': 'Yes', '✗': 'No', '≥': '>=', '≤': '<=', '×': 'x' }
const CP1252 = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'
const pdfText = (s) => [...String(s)].map((ch) => PDF_MAP[ch] ?? (ch.charCodeAt(0) <= 0xff || CP1252.includes(ch) ? ch : '?')).join('')
async function toPdf({ header, rows }, title) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const wide = header.length > 6
  const doc = new jsPDF({ orientation: wide ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' })
  const when = new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
  doc.setFontSize(13); doc.text(pdfText(title), 40, 40)
  doc.setFontSize(8.5); doc.setTextColor(110)
  doc.text(pdfText(`${document.title || 'ERP'} · downloaded ${when} · ${rows.length} row${rows.length === 1 ? '' : 's'}`), 40, 56)
  const numCols = header.map((_, i) => rows.length > 0 && rows.every((r) => r[i].v === '' || asNumber(r[i]) !== null))
  autoTable(doc, {
    startY: 66, head: [header.map(pdfText)], body: rows.map((r) => r.map((c) => pdfText(c.v))),
    styles: { fontSize: wide ? 7 : 8, cellPadding: 3, overflow: 'linebreak' },
    headStyles: { fillColor: [238, 242, 247], textColor: 30, fontStyle: 'bold' },
    columnStyles: Object.fromEntries(numCols.map((n, i) => [i, n ? { halign: 'right' } : {}])),
    margin: { left: 40, right: 40 },
    didDrawPage: () => {
      doc.setFontSize(7.5); doc.setTextColor(140)
      doc.text(`Page ${doc.getNumberOfPages()}`, doc.internal.pageSize.getWidth() - 80, doc.internal.pageSize.getHeight() - 20)
    },
  })
  return doc.output('blob')
}
