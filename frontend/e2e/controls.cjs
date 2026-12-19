// Browser walk-through: approval modes, roles with SoD checks, evidenced opening-balance correction (dev mode).
// Needs: fresh database (migrations 0001-0003 + seed), API on :3000 with AUTH_MODE=dev, `vite preview` on :4173.
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.BASE_URL || 'http://localhost:4173';
const SHOTS = process.env.SHOTS || '/tmp/erp-shots';
fs.mkdirSync(SHOTS, { recursive: true });
const out = (n) => `${SHOTS}/${n}.png`;
const T = 'a0000000-0000-0000-0000-000000000001';
const U = { maker: '30000000-0000-0000-0000-000000000001', checker: '30000000-0000-0000-0000-000000000002',
  fc: '30000000-0000-0000-0000-000000000004', admin: '30000000-0000-0000-0000-000000000005' };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  const log = (...a) => console.log('•', ...a);
  const signIn = async (name) => {
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${BASE}/#/journals`); await page.reload();
    await page.getByRole('button', { name: new RegExp(name) }).click();
    await page.waitForSelector('.who');
    await page.locator('.le-pick select').selectOption('XYZL');
    await page.waitForTimeout(300);
  };
  const apiAs = (user) => ({ headers: { 'x-tenant-id': T, 'x-user-id': user, 'x-erp-request': '1' } });

  await page.goto(BASE);

  // 1. Admin: approval flow and roles
  await signIn('Arjun Admin');
  await page.goto(`${BASE}/#/users`);
  await page.waitForSelector('table.grid tbody tr');
  log('admin sees approval settings:', await page.locator('.card.approval').count(), '(needs master.manage; admin has it)');
  await page.locator('.card.approval select').selectOption('direct');
  await page.locator('.card.approval button', { hasText: 'Save' }).click();
  await page.waitForSelector('text=Approval flow saved');
  log('XYZL set to direct');
  // conflicting authorities
  await page.locator('tr', { hasText: 'Chetan Checker' }).getByRole('button', { name: 'Roles' }).click();
  await page.locator('.role-pick', { hasText: 'Super Admin' }).click();
  await page.getByRole('button', { name: 'Save roles' }).click();
  await page.waitForSelector('.alert.error');
  log('SoD refusal:', (await page.locator('.alert.error').innerText()).slice(0, 110));
  await page.screenshot({ path: out('c1-sod-refused') });
  await page.getByRole('button', { name: 'Cancel' }).click();
  // give maker direct posting
  await page.locator('tr', { hasText: 'Asha Maker' }).getByRole('button', { name: 'Roles' }).click();
  await page.locator('.role-pick', { hasText: 'Accountant (posts directly)' }).click();
  await page.locator('.role-pick').filter({ has: page.locator('b', { hasText: /^Accountant$/ }) }).click();
  await page.getByRole('button', { name: 'Save roles' }).click();
  await page.waitForSelector('text=Roles saved for Asha Maker');
  log('maker roles:', await page.locator('tr', { hasText: 'Asha Maker' }).locator('td').nth(2).innerText());

  // 2. Maker posts directly
  await signIn('Asha Maker');
  await page.goto(`${BASE}/#/journal/new`);
  await page.waitForSelector('table.entry');
  log('button label in direct mode:', await page.locator('.actions.end .btn.primary').innerText());
  const row = (i) => page.locator('table.entry tbody tr').nth(i);
  await row(0).locator('select').nth(0).selectOption('500300'); await row(0).locator('input.num').fill('180');
  await row(0).locator('select').nth(3).selectOption('AC'); await row(0).locator('select').nth(4).selectOption('ADMIN');
  await row(1).locator('select').nth(0).selectOption('100100'); await row(1).locator('select').nth(1).selectOption('C');
  await row(1).locator('input.num').fill('180'); await row(1).locator('select').nth(3).selectOption('AC');
  await page.locator('.head-form input').nth(3).fill('Bank charges December');
  await page.getByRole('button', { name: 'Save and post' }).click();
  await page.waitForSelector('.badge.s-posted');
  log('posted directly:', (await page.locator('h1').innerText()).replace(/\n/g, ' '), '|', await page.locator('.facts', { hasText: 'Prefix' }).locator('div', { hasText: 'Prefix' }).innerText().catch(() => ''));
  await page.screenshot({ path: out('c2-direct-posted') });

  // 3. Opening balances via API (upload screens are ERP-11), lock on exact match
  const req = page.context().request;
  let r = await req.post(`${BASE}/api/v1/journals`, { ...apiAs(U.fc), data: { leCode: 'XYZL', docType: 'OB', docDate: '2026-11-30', postingDate: '2026-11-30',
    lines: [{ accountCode: '100100', dc: 'D', amount: 320000, businessPlaceCode: 'XYZ-UP', profitCentreCode: 'AC' },
            { accountCode: '300100', dc: 'C', amount: 320000, businessPlaceCode: 'XYZ-UP', profitCentreCode: 'AC' }] } });
  const ob = await r.json();
  await req.post(`${BASE}/api/v1/journals/${ob.doc_id}/submit`, apiAs(U.fc));
  await req.post(`${BASE}/api/v1/journals/${ob.doc_id}/approve`, apiAs(U.checker));
  await req.post(`${BASE}/api/v1/migration/XYZL/legacy-tb`, { ...apiAs(U.fc), data: { rows: [{ accountCode: '100100', balance: 320000 }, { accountCode: '300100', balance: -320000 }] } });
  r = await req.post(`${BASE}/api/v1/migration/XYZL/lock`, apiAs(U.fc));
  log('lock on exact match:', r.status());

  // 4. FC raises an evidenced correction from the OB document
  await signIn('Farhan Controller');
  await page.goto(`${BASE}/#/journal/${ob.doc_id}`);
  await page.getByRole('link', { name: 'Raise correction (OC)' }).click();
  await page.waitForSelector('text=Opening balance correction');
  await page.locator('.head-form input').nth(3).fill('HDFC statement of 30 Nov shows 75 more than the legacy ledger');
  await row(0).locator('select').nth(0).selectOption('100100'); await row(0).locator('input.num').fill('75'); await row(0).locator('select').nth(3).selectOption('AC');
  await row(1).locator('select').nth(0).selectOption('300100'); await row(1).locator('select').nth(1).selectOption('C');
  await row(1).locator('input.num').fill('75'); await row(1).locator('select').nth(3).selectOption('AC');
  await page.screenshot({ path: out('c3-oc-entry') });
  await page.getByRole('button', { name: 'Save draft and add evidence' }).click();
  await page.waitForSelector('.evidence');
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await page.waitForSelector('.alert.error');
  log('submit without evidence:', (await page.locator('.alert.error').first().innerText()).slice(0, 80));
  const tmp = '/tmp/hdfc-statement-nov26.pdf';
  fs.writeFileSync(tmp, '%PDF-1.4\n% synthetic test statement, closing balance 3,20,075.00\n');
  await page.locator('.evidence input[type=file]').setInputFiles(tmp);
  await page.locator('.evidence input.grow').fill('Closing balance page');
  await page.getByRole('button', { name: 'Attach' }).click();
  await page.waitForSelector('.evidence tbody tr');
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await page.waitForSelector('.badge.s-submitted');
  log('correction submitted with evidence');

  await signIn('Chetan Checker');
  await page.goto(`${BASE}/#/inbox`);
  await page.locator('table.grid tbody tr', { hasText: 'OC' }).click();
  await page.getByRole('button', { name: 'Approve and post' }).click();
  await page.waitForSelector('.badge.s-posted');
  await page.screenshot({ path: out('c4-oc-posted'), fullPage: true });
  log('correction posted:', (await page.locator('h1').innerText()).replace(/\n/g, ' '), '| corrects:', await page.locator('.facts a.mono').innerText());

  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close();
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
