// Browser walk-through: organisation masters (OX18) - add, edit, deactivate, delete (dev mode).
// Needs: fresh database (all migrations + seed), API on :3000 with AUTH_MODE=dev, `vite preview` on :4173.
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.BASE_URL || 'http://localhost:4173';
const SHOTS = process.env.SHOTS || '/tmp/erp-shots';
fs.mkdirSync(SHOTS, { recursive: true });

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const log = (...a) => console.log('•', ...a);
  const panel = page.locator('form.edit-panel');
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const byLabel = (scope, label) => scope.locator('label.field').filter({ has: page.locator(':scope > span', { hasText: new RegExp('^' + esc(label)) }) }).first().locator('input, select, textarea').first();
  const field = (label) => byLabel(panel.locator(':scope > .form-grid'), label);
  const addrField = (legend, label) => byLabel(panel.locator('fieldset', { hasText: legend }), label);
  const tab = (name) => page.getByRole('tab', { name }).click();
  const saved = (text) => page.waitForSelector(`.alert.ok:has-text("${text}")`);

  await page.goto(BASE); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.getByRole('button', { name: /Farhan Controller/ }).click();
  await page.waitForSelector('.who');
  await page.goto(`${BASE}/#/org`);
  await page.waitForSelector('.tabs');

  // legal entities: details, add, edit, deactivate, delete
  await page.locator('a', { hasText: 'XYZL' }).first().click();
  log('XYZL registered office:', (await page.locator('.detail-row dd').first().innerText()).slice(0, 70));
  await page.getByRole('button', { name: 'Add legal entity' }).click();
  await field('Code').fill('NEWL'); await field('Short code').fill('NW'); await field('Legal name').fill('New Entity Ltd');
  await field('CIN').fill('U10402UP2020PLC123456'); await field('PAN').fill('NEWPL9999N'); await field('TAN').fill('LKNN11111N');
  await field('Contact person').fill('Test Person'); await field('Contact e-mail').fill('a@new.test');
  await addrField('Registered office', 'Address line 1').fill('8 Test Street');
  await addrField('Registered office', 'Taluka').fill('Mathura'); await addrField('Registered office', 'District').fill('Mathura');
  await addrField('Registered office', 'State').selectOption('09'); await addrField('Registered office', 'PIN').fill('281001');
  await page.screenshot({ path: `${SHOTS}/org-1-add-le.png`, fullPage: true });
  await panel.getByRole('button', { name: 'Save' }).click();
  await saved('Legal entity NEWL created');
  log('NEWL created');
  const row = page.locator('tr', { has: page.locator('a', { hasText: 'NEWL' }) });
  await row.getByRole('button', { name: 'Edit' }).click();
  await field('Legal name').fill('New Entity Limited');
  await panel.getByRole('button', { name: 'Save' }).click(); await saved('NEWL saved.');
  await row.getByRole('button', { name: 'Deactivate' }).click(); await saved('NEWL deactivated.');
  log('NEWL status:', await row.locator('.status').innerText());
  // change history: who changed what, when
  await row.getByRole('button', { name: 'History' }).click();
  await page.getByRole('dialog').locator('tbody tr').first().waitFor();
  const hrows = (await page.getByRole('dialog').locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
  log('NEWL history:', hrows.length, 'rows; e.g.', hrows.filter((t) => /legal name|name|active/.test(t)).slice(0, 2).join(' | '));
  if (!hrows.some((t) => /New Entity Limited/.test(t))) { console.error('ASSERT FAILED: name change not in history'); process.exit(1); }
  await page.screenshot({ path: `${SHOTS}/org-1d-history.png`, fullPage: true });
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  // deletion is a request by the ERP MDM Manager, approved by the ERP Controller
  const sw = page.locator('select[aria-label="Switch test user"]');
  const switchTo = async (name) => { await sw.selectOption(await sw.locator('option', { hasText: name }).getAttribute('value')); await page.waitForSelector(`.who strong:has-text("${name}")`); await page.waitForSelector('.tabs') }
  await switchTo('Meera MDM Manager'); await tab('Legal entities');
  await row.getByRole('button', { name: 'Delete' }).click();
  const dlg = page.getByRole('dialog');
  log('delete NEWL:', (await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 200));
  await dlg.locator('textarea').fill('Set up by mistake during testing');
  await dlg.getByRole('button', { name: /^Request deletion/ }).click(); await page.waitForSelector('.alert.ok:has-text("Deletion request")');
  log('request:', await page.locator('.alert.ok').innerText());
  await switchTo('Rohan ERP Controller'); await page.getByRole('tab', { name: /Governance/ }).click();
  const rq = page.locator('tr', { hasText: 'NEWL' }).first();
  log('waiting request:', (await rq.innerText()).replace(/\s+/g, ' ').slice(0, 160));
  await page.screenshot({ path: `${SHOTS}/org-1c-governance.png`, fullPage: true });
  await rq.getByRole('button', { name: 'Approve' }).click(); await page.waitForSelector('.alert.ok:has-text("NEWL deleted")');
  log('approved:', await page.locator('.alert.ok').innerText());
  // authority change: profit-centre edit, single operator -> second person; provisional with follow-ups
  await page.getByRole('combobox', { name: 'Profit centre edit' }).selectOption('second_person');
  const pd = page.getByRole('dialog', { name: 'Propose an authority change' });
  await pd.locator('textarea').fill('Profit centre changes need a checker');
  await pd.getByRole('button', { name: 'Propose change' }).click(); await page.waitForSelector('.alert.ok:has-text("provisional")');
  const card = page.locator('.change-card', { hasText: 'Change 1' });
  const ctext = (await card.innerText()).replace(/\s+/g, ' ');
  log('change card:', ctext.slice(0, 400));
  if (!/Impacted users: Arjun Admin, Farhan Controller, Meera MDM Manager/.test(ctext)) { console.error('ASSERT FAILED: impacted users'); process.exit(1); }
  if (!(await page.locator('td', { hasText: 'Single operator → Second person' }).count())) { console.error('ASSERT FAILED: provisional chip'); process.exit(1); }
  await card.locator('input[aria-label^="Note for follow-up"]').first().fill('Arjun to raise requests only');
  await card.getByRole('button', { name: 'Mark done' }).first().click(); await page.waitForSelector('.alert.ok:has-text("Follow-up action cleared")');
  await page.locator('.change-card', { hasText: 'Change 1' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/org-1d-authority-change.png`, fullPage: true });
  await page.locator('.change-card', { hasText: 'Change 1' }).getByRole('button', { name: 'Withdraw change' }).click();
  await page.waitForSelector('.alert.ok:has-text("Change 1 withdrawn")');
  // maker / checker for profit-centre changes: propose, clear the reviews, it takes effect
  await page.getByRole('combobox', { name: 'Profit centre edit' }).selectOption('second_person');
  await pd.locator('textarea').fill('Profit centre changes need a checker');
  await pd.getByRole('button', { name: 'Propose change' }).click(); await page.waitForSelector('.alert.ok:has-text("provisional")');
  const card2 = page.locator('.change-card', { hasText: 'Change 2' });
  while (await card2.getByRole('button', { name: 'Mark done' }).count()) {
    await card2.locator('input[aria-label^="Note for follow-up"]').first().fill('Roles split');
    await card2.getByRole('button', { name: 'Mark done' }).first().click(); await page.waitForSelector('.alert.ok:has-text("Follow-up action cleared")');
  }
  if (!/Effective/.test(await page.locator('.change-card', { hasText: 'Change 2' }).innerText())) { console.error('ASSERT FAILED: change 2 not effective'); process.exit(1); }
  log('sensitive fields:', (await page.locator('tr', { hasText: 'Legal entity' }).filter({ hasText: 'Legal name' }).first().innerText()).replace(/\s+/g, ' ').slice(0, 160));
  log('serial gaps:', (await page.locator('.report-section', { has: page.locator('h3', { hasText: 'Serial-number gaps' }) }).locator('tbody').innerText()).replace(/\s+/g, ' ').slice(0, 160));

  // the MDM manager changes a profit centre's validity: it waits; the name is saved at once
  await switchTo('Meera MDM Manager'); await tab('Profit centres');
  await page.locator('tr', { hasText: '01UVTA' }).first().getByRole('button', { name: 'Edit' }).click();
  await field('Valid to').fill('2031-03-31'); await field('Name').fill('Trading UV');
  await panel.getByRole('button', { name: 'Save' }).click();
  await page.waitForSelector('.alert.error, [role=alert]');
  log('no reason:', (await page.locator('.alert.error, [role=alert]').first().innerText()).slice(0, 160));
  await page.getByRole('textbox', { name: 'Reason for the change' }).fill('Line closes after FY 2030-31');
  await panel.getByRole('button', { name: 'Save' }).click(); await page.waitForSelector('.alert.ok:has-text("waiting for approval")');
  log('saved:', await page.locator('.alert.ok').innerText());
  await page.locator('tr', { hasText: '01UVTA' }).first().getByRole('button', { name: 'Edit' }).click();
  log('pending on the record:', (await panel.innerText()).replace(/\s+/g, ' ').slice(0, 220)); await page.screenshot({ path: `${SHOTS}/org-1e0-pending.png` });
  await panel.getByRole('button', { name: 'Close' }).first().click();
  await switchTo('Rohan ERP Controller'); await page.getByRole('tab', { name: /Governance/ }).click();
  const crq = page.locator('tr', { hasText: '01UVTA' }).first();
  log('change request:', (await crq.innerText()).replace(/\s+/g, ' ').slice(0, 220));
  await page.screenshot({ path: `${SHOTS}/org-1e-change-request.png`, fullPage: true });
  await crq.getByRole('button', { name: 'Approve' }).click(); await page.waitForSelector('.alert.ok:has-text("changed (Valid to)")');
  log('approved:', await page.locator('.alert.ok').innerText());
  await switchTo('Farhan Controller'); await tab('Legal entities');
  if (await page.locator('tr', { hasText: 'NEWL' }).count()) { console.error('ASSERT FAILED: NEWL still listed'); process.exit(1); }

  const xyz = page.locator('tr', { has: page.locator('a', { hasText: 'XYZL' }) }).first();
  await xyz.getByRole('button', { name: 'Delete' }).click();
  await page.waitForSelector('[role=dialog] >> text=Not yet: roll these back first.');
  log('XYZL delete blocked:', (await page.getByRole('dialog').locator('.impact-list').innerText()).replace(/\s+/g, ' ').slice(0, 200));
  if (await page.getByRole('dialog').getByRole('button', { name: /^Delete/ }).count()) { console.error('ASSERT FAILED: delete offered'); process.exit(1); }
  await page.screenshot({ path: `${SHOTS}/org-1b-delete-blocked.png`, fullPage: true });
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();

  // product group, plant, profit centre, cost centre
  await tab('Product groups');
  await page.getByRole('button', { name: 'Add product group' }).click();
  await field('Letter').fill('F'); await field('Name').fill('FMCG'); await field('Definition').fill('Packaged consumer goods');
  await panel.getByRole('button', { name: 'Save' }).click(); await saved('F added.');
  await tab('Plants');
  await page.getByRole('button', { name: 'Add plant' }).click();
  await field('Legal entity').selectOption('XYZL'); await field('GSTIN').selectOption('XYZ-KA');
  await field('Plant number').fill('4a');
  log('number field keeps digits only:', await field('Plant number').inputValue(), '| code shown:', await panel.locator('label.field', { hasText: 'Plant number' }).locator('b').innerText());
  await field('Plant number').fill('04');
  await field('Function').selectOption('CNF');
  await addrField('Plant address', 'Address line 1').fill('2 Depot Road'); await addrField('Plant address', 'City').fill('Bengaluru');
  log('state fixed by GSTIN:', await addrField('Plant address', 'State').inputValue(), '| name built:', await field('Name').inputValue());
  await addrField('Plant address', 'PIN').fill('281001');
  log('PIN check:', await panel.locator('fieldset', { hasText: 'Plant address' }).locator('.bad-text').innerText());
  await addrField('Plant address', 'PIN').fill('560058');
  await byLabel(panel.locator('fieldset', { hasText: 'Primary profit centre' }), 'Segment').selectOption('K');
  await byLabel(panel.locator('fieldset', { hasText: 'Primary profit centre' }), 'Product group').selectOption('F');
  await byLabel(panel.locator('fieldset', { hasText: 'Primary profit centre' }), 'Definition of this profit centre').fill('Carrying and forwarding of FMCG goods at Bengaluru');
  log('profit centre preview:', await panel.locator('fieldset', { hasText: 'Primary profit centre' }).locator('b.mono').innerText());
  await page.screenshot({ path: `${SHOTS}/org-3-plant.png`, fullPage: true });
  await panel.getByRole('button', { name: 'Save' }).click(); await saved('Plant 04XZ added. Profit centre 04XZKF.');
  log('plant row:', (await page.locator('tr', { hasText: '04XZ' }).first().innerText()).replace(/\s+/g, ' ').slice(0, 90));
  await tab('Cost centres');
  await page.getByRole('button', { name: 'Allocate cost centres' }).click();
  await field('Profit centre').selectOption('04XZKF'); await field('Department').selectOption('H');
  const entries = await panel.locator('fieldset.pick-list tbody tr td:nth-child(2)').allInnerTexts();
  log('catalogue entries offered for H:', entries.join(' '));
  if (entries.join(' ') !== 'H01 H02 H03') { console.error('ASSERT FAILED: H entries'); process.exit(1); }
  await panel.getByRole('checkbox', { name: 'Allocate H01' }).click(); await panel.getByRole('checkbox', { name: 'Allocate H03' }).click();
  await page.screenshot({ path: `${SHOTS}/org-4-allocate.png`, fullPage: true });
  await panel.getByRole('button', { name: 'Allocate selected (2)' }).click(); await saved('2 cost centres allocated to 04XZKF: 04XZKFH01, 04XZKFH03.');
  log('allocated:', (await page.locator('tr', { hasText: '04XZKFH03' }).first().innerText()).replace(/\s+/g, ' ').slice(0, 110));
  await tab('Profit centres');
  const pc = page.locator('tr', { hasText: '04XZKF' });
  await pc.getByRole('button', { name: 'Delete' }).click();
  await page.waitForSelector('[role=dialog] >> text=Not yet: roll these back first.');
  log('profit centre in use:', (await page.getByRole('dialog').locator('.impact-list').innerText()).replace(/\s+/g, ' '));
  await page.screenshot({ path: `${SHOTS}/org-2-pc.png`, fullPage: true });

  // read-only for the maker (History stays visible to everyone)
  await sw.selectOption(await sw.locator('option', { hasText: 'Asha Maker' }).getAttribute('value'));
  await page.waitForSelector('.who strong:has-text("Asha Maker")'); await page.waitForSelector('.tabs');
  log('maker: add buttons', await page.locator('.tab-actions button').count(), '| row actions', await page.locator('.row-actions button:not(:has-text("History"))').count(), '| history links', await page.locator('.row-actions button:has-text("History")').count());

  log('page errors:', errors.length ? errors : 'none');
  await browser.close();
  if (errors.length) process.exit(1);
})();
