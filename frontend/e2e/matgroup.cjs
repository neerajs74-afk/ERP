// Browser walk-through: material groups (pair-coded) and posting periods by account type (dev mode).
// Needs: fresh database (migrations 0001-0006 + seed), API on :3000 with AUTH_MODE=dev, `vite preview` on :4173.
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
  const signIn = async (name) => {
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${BASE}/#/journals`); await page.reload();
    await page.getByRole('button', { name: new RegExp(name) }).click();
    await page.waitForSelector('.who');
    await page.locator('.le-pick select').selectOption('XYZL');
    await page.waitForTimeout(300);
  };
  await page.goto(BASE);
  await signIn('Farhan Controller');

  // material groups
  await page.goto(`${BASE}/#/material-groups`);
  await page.waitForSelector('text=Pair tables');
  log('groups listed:', await page.locator('h2:has-text("Material groups") + table tbody tr').count());
  const add = page.locator('form.head-form').last();
  await add.locator('select').selectOption('3');
  await add.locator('input').nth(0).fill('52');
  await add.locator('input').nth(1).fill('2 litre');
  await add.getByRole('button', { name: 'Add code' }).click();
  await page.waitForSelector('text=Code 52 added.');
  await add.locator('select').selectOption('3');
  await add.locator('input').nth(0).fill('01');
  await add.locator('input').nth(1).fill('clash');
  await add.getByRole('button', { name: 'Add code' }).click();
  await page.waitForSelector('text=ERP-MAT-011');
  log('pair clash refused: ERP-MAT-011');

  const code = page.locator('form.mg-form input').first();
  await code.fill('55SU01PJ');
  await page.waitForSelector('form.mg-form .bad-text');
  log('misplaced pair explained:', (await page.locator('form.mg-form .bad-text').innerText()).slice(0, 70));
  await code.fill('01su52pb');
  await page.waitForSelector('.pairs .pair.ok >> nth=3');
  await page.screenshot({ path: `${SHOTS}/mg-1-decode.png`, fullPage: true });
  await page.getByRole('button', { name: 'Create group' }).click();
  await page.waitForSelector('text=Material group 01SU52PB created.');
  log('created 01SU52PB as:', await page.locator('tr', { hasText: '01SU52PB' }).locator('td').nth(1).innerText());
  await page.screenshot({ path: `${SHOTS}/mg-2-list.png`, fullPage: true });

  // posting periods by account type
  await page.goto(`${BASE}/#/periods`);
  await page.waitForSelector('table.periods');
  await page.locator('select[aria-label="Account type"]').selectOption('K');
  await page.waitForSelector('text=Entries for');
  const cell = page.getByRole('button', { name: 'Period 9 finance K open' });
  log('December vendors before:', await cell.innerText());
  await cell.click();
  await page.waitForSelector('button[aria-label="Period 9 finance K closed"]');
  log('December vendors after:', await page.getByRole('button', { name: 'Period 9 finance K closed' }).innerText());
  await page.screenshot({ path: `${SHOTS}/mg-3-periods-K.png`, fullPage: false });
  await page.locator('select[aria-label="Account type"]').selectOption('+');
  await page.waitForTimeout(300);
  log('"+" view flags the entry:', await page.locator('tr', { has: page.getByRole('button', { name: 'Period 9 finance + open' }) }).locator('td .muted.small').first().innerText());

  log('page errors:', errors.length ? errors : 'none');
  await browser.close();
  if (errors.length) process.exit(1);
})();
