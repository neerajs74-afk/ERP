// End-to-end UI walk-through of Phase 0 screens against a freshly seeded synthetic tenant.
// Needs: API on :3000, `vite preview` on :4173, Chrome, and `npm i -D playwright` (no browser download needed).
// Run: node e2e/flow.cjs   (screenshots go to $SHOTS, default /tmp/erp-shots)
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://localhost:4173';
const SHOTS = process.env.SHOTS || '/tmp/erp-shots';
require('fs').mkdirSync(SHOTS, { recursive: true });
const out = (n) => `${SHOTS}/${n}.png`;

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const log = (...a) => console.log('•', ...a);

  const signIn = async (name) => {
    await page.evaluate(() => localStorage.clear());
    await page.goto(BASE + '/#/journals');
    await page.reload();
    await page.getByRole('button', { name: new RegExp(name) }).click();
    await page.waitForSelector('.who');
    await page.locator('.le-pick select').selectOption('XYZL');
    await page.waitForTimeout(300);
  };
  const fillLine = async (i, { acct, dc, amt, pc, cc, bp, due }) => {
    const row = page.locator('table.entry tbody tr').nth(i);
    const sel = row.locator('select');
    await sel.nth(0).selectOption(acct);
    await sel.nth(1).selectOption(dc);
    await row.locator('input.num').fill(String(amt));
    await sel.nth(3).selectOption(pc);
    if (cc) await sel.nth(4).selectOption(cc);
    if (bp) await sel.nth(5).selectOption(bp);
    if (due) await row.locator('input[type=date]').fill(due);
  };

  // 1. sign-in screen
  await page.goto(BASE);
  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE);
  await page.waitForSelector('.user-pick');
  await page.screenshot({ path: out('01-signin') });
  log('sign-in lists', await page.locator('.user-pick').count(), 'users');

  // 2. maker enters rent journal
  await signIn('Asha Maker');
  await page.goto(BASE + '/#/journal/new');
  await page.waitForSelector('table.entry');
  await page.locator('.head-form input[type=date]').nth(0).fill('2026-12-05');
  await page.locator('.head-form input[type=date]').nth(1).fill('2026-12-05');
  await page.locator('.head-form input').nth(2).fill('RENT-DEC-26');
  await page.locator('.head-form input').nth(3).fill('December office rent, Mathura');
  await fillLine(0, { acct: '500100', dc: 'D', amt: 45000, pc: '03XZAC', cc: '03XZACA01' });
  await fillLine(1, { acct: '100100', dc: 'C', amt: 40000, pc: '03XZAC' });
  log('difference shown:', await page.locator('.tot.bad').innerText());
  await page.getByRole('button', { name: 'balance on last line' }).click();
  log('after balance:', await page.locator('.tot.ok').innerText());
  await page.screenshot({ path: out('02-entry') });
  await page.getByRole('button', { name: 'Save and submit for approval' }).click();
  await page.waitForSelector('.badge.s-submitted');
  await page.screenshot({ path: out('03-submitted') });
  log('submitted:', await page.locator('h1').innerText());

  // 3. maker enters a large vendor journal (needs Finance Manager)
  await page.goto(BASE + '/#/journal/new');
  await page.waitForSelector('table.entry');
  await page.locator('.head-form input[type=date]').nth(1).fill('2026-12-08');
  await page.locator('.head-form input').nth(3).fill('Freight inward, Q3 mustard seed');
  await fillLine(0, { acct: '500200', dc: 'D', amt: 600000, pc: '03XZAC', cc: '03XZACA01' });
  await fillLine(1, { acct: '200100', dc: 'C', amt: 600000, pc: '03XZAC', bp: 'V0001|vendor', due: '2027-01-22' });
  await page.getByRole('button', { name: 'Save and submit for approval' }).click();
  await page.waitForSelector('.badge.s-submitted');
  log('large journal submitted');

  // 4. checker inbox, approve rent, try the large one
  await signIn('Chetan Checker');
  await page.goto(BASE + '/#/inbox');
  await page.waitForSelector('table.grid tbody tr');
  await page.screenshot({ path: out('04-inbox') });
  log('inbox rows:', await page.locator('table.grid tbody tr').count());
  await page.locator('table.grid tbody tr', { hasText: 'RENT-DEC-26' }).click();
  await page.getByRole('button', { name: 'Approve and post' }).click();
  await page.waitForSelector('.badge.s-posted');
  await page.screenshot({ path: out('05-posted') });
  log('posted:', await page.locator('h1').innerText());

  await page.goto(BASE + '/#/inbox');
  await page.locator('table.grid tbody tr', { hasText: 'Freight' }).click();
  await page.waitForSelector('text=must approve it');
  log('approve button for checker:', await page.getByRole('button', { name: 'Approve and post' }).count());
  await page.screenshot({ path: out('06-threshold') });
  log('threshold notice:', await page.locator('.alert', { hasText: 'Finance Manager' }).innerText());

  // 5. senior approves via T-code FBV0
  await signIn('Sunita Manager');
  await page.locator('.tcode input').fill('fbv0');
  await page.locator('.tcode input').press('Enter');
  await page.waitForSelector('table.grid tbody tr');
  await page.locator('table.grid tbody tr', { hasText: 'Freight' }).click();
  await page.getByRole('button', { name: 'Approve and post' }).click();
  await page.waitForSelector('.badge.s-posted');
  log('senior posted:', await page.locator('h1').innerText());

  // 6. reverse the rent journal as checker
  await signIn('Chetan Checker');
  await page.goto(BASE + '/#/journals?status=posted');
  await page.locator('table.grid tbody tr', { hasText: 'RENT-DEC-26' }).click();
  await page.locator('.act-panel input[type=date]').fill('2026-12-10');
  await page.getByRole('button', { name: 'Reverse document' }).click();
  await page.waitForSelector('text=RV/XYZL');
  await page.screenshot({ path: out('07-reversal') });
  log('reversal:', await page.locator('h1').innerText());

  // 7. trial balance via T-code F.01, partner ledger, periods
  await signIn('Farhan Controller');
  await page.locator('.tcode input').fill('F.01');
  await page.locator('.tcode input').press('Enter');
  await page.waitForTimeout(2500); await page.screenshot({ path: out('08-trial-balance') });
  await page.waitForSelector('.alert.ok');
  log('TB:', await page.locator('.alert.ok').innerText(), '| total row:', await page.locator('tfoot').innerText());

  await page.goto(BASE + '/#/bp?role=vendor');
  await page.waitForSelector('.page-head select');
  await page.locator('.page-head select').selectOption('V0001');
  await page.waitForSelector('table.grid tbody tr');
  log('vendor ledger:', await page.locator('table.grid tbody tr').last().innerText());
  await page.screenshot({ path: out('09-vendor-ledger') });

  await page.goto(BASE + '/#/periods');
  await page.waitForSelector('table.periods');
  await page.screenshot({ path: out('10-periods'), fullPage: true });
  log('open pills:', await page.locator('.pill.on').count());

  await page.goto(BASE + '/#/journals');
  await page.waitForSelector('table.grid tbody tr');
  await page.screenshot({ path: out('11-journals') });

  console.log(errors.length ? 'BROWSER ERRORS:\n' + errors.join('\n') : 'No browser errors');
  await browser.close();
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
