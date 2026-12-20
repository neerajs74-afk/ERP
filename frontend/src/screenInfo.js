// One-line "what this screen does" for every screen, shown under the top bar.
export function screenInfo(path, query) {
  if (path === '/journal/new') return query.get('oc')
    ? 'Opening-balance correction (OC): adjusts an accepted opening balance without changing it, with a reason and evidence, approved by a second person.'
    : 'Enter a journal (FB50): lines with business place, profit centre and cost centre. Save as draft, then submit for approval or post directly if your role allows.'
  if (/^\/journal\/[^/]+\/edit$/.test(path)) return 'Change a draft or rejected journal before submitting it again. Posted journals cannot be changed; reverse them instead.'
  if (path.startsWith('/journal/')) return 'One journal in full (FB03): lines, approval history and evidence. Approve, reject, reverse or attach evidence from here, depending on your role.'
  const map = {
    '/journals': 'All journals of the selected legal entity (FB03): filter by status and open any document. Drafts, submitted, posted and reversed documents are listed.',
    '/inbox': 'Journals waiting for your approval (FBV0). You cannot approve your own documents, and amounts above the LE limit need the higher approval permission.',
    '/tb': 'Trial balance (F.01) for a fiscal year and period range: debit, credit and balance per account. It must always balance to zero.',
    '/periods': 'Open and close posting periods (OB52) per role group, and per account type (+ all, A, D, K, M, S). Reopening a closed period needs a reason and Super Admin rights.',
    '/users': 'Users and roles (SU01): assign roles per legal entity, send set-password links, and set each LE\'s approval mode. Conflicting role combinations are blocked.',
    '/migration': 'Opening balances (LTMC): download templates, upload the legacy trial balance and open items, compare, then accept the staged balances or delete them to reload.',
    '/series': 'GST document series (FBN1) per GSTIN and fiscal year: prefix and number format for invoices, credit notes and other GST documents. Formats freeze once used.',
    '/org': 'Organisation structure (OX18): add, edit, activate or deactivate and delete the group, legal entities, GSTINs, plants, segments, product groups, profit centres and cost centres, with full registration and address details. Every list can be searched, filtered and sorted; the Status report shows gaps, such as a profit centre without a cost centre.',
    '/material-groups': 'Material group codes (OMSF): build codes from 2-character pairs (group, base material, pack size, pack type) and maintain the pair tables.',
    '/materials': 'Materials (MM01/MM03): create a material numbered from its type range, add alternative units and extend it to plants with price and planning data.',
    '/material-types': 'Material types (OMS2): each type\'s number range, price control (moving average or standard), valuation class and whether it can be bought, made or sold.',
  }
  if (path === '/bp') return query.get('role') === 'customer'
    ? 'Customer ledger (FBL5N): open and cleared items per customer, from the customer reconciliation account.'
    : 'Vendor ledger (FBL1N): open and cleared items per vendor, from the vendor reconciliation account.'
  return map[path] ?? map['/journals']
}
