// Browser walk-through: opening balance cockpit (upload, row errors, guided acceptance, delete for reload) and GST series.
// Needs: fresh database (migrations 0001-0006 + seed), API on :3000 with AUTH_MODE=dev, `vite preview` on :4173.
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.BASE_URL || 'http://localhost:4173';
const SHOTS = process.env.SHOTS || '/tmp/erp-shots';
fs.mkdirSync(SHOTS, { recursive: true });
const out = (n) => `${SHOTS}/${n}.png`;
const tmp = (name, text) => { const p = `/tmp/${name}`; fs.writeFileSync(p, text); return p; };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  const log = (...a) => console.log('•', ...a);
  const card = (title) => page.locator('.card.upload', { hasText: title });
  const upload = async (title, path) => {
    await card(title).locator('input[type=file]').setInputFiles(path);
    await card(title).getByRole('button', { name: 'Upload' }).click();
    await card(title).locator('.alert').waitFor();
  };

  await page.goto(BASE);
  await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.getByRole('button', { name: /Farhan Controller/ }).click();
  await page.waitForSelector('.who');
  await page.locator('.le-pick select').selectOption('XYZL');
  await page.locator('.tcode input').fill('LTMC'); await page.locator('.tcode input').press('Enter');
  await page.waitForSelector('h1:has-text("Opening balances")');

  // 1. a file with mistakes
  await upload('GL balances', tmp('gl-bad.csv',
    'account_code,business_place,profit_centre,cost_centre,balance,text\n100100,XYZ-UP,01XZAC,,250000,Bank\n200100,XYZ-UP,01XZAC,,-18500,Vendors\n500100,XYZ-UP,01XZAC,,1200,Rent YTD\n'));
  log('row errors:', await card('GL balances').locator('.errors tbody tr').count(), '|', (await card('GL balances').locator('.errors tbody tr').first().innerText()).replace(/\s+/g, ' '));
  await page.screenshot({ path: out('m1-row-errors') });

  // 2. correct files, with a 500 difference against the legacy TB
  await upload('GL balances', tmp('gl.csv',
    'account_code,business_place,profit_centre,cost_centre,balance,text\n100100,XYZ-UP,01XZAC,,"2,50,000.00",HDFC current\n120100,XYZ-KA,01XZPE,,40000,Mustard seed\n300100,XYZ-UP,01XZAC,,"(2,71,500)",Share capital\n500100,XYZ-UP,01XZAC,01XZACA01,"1,500",Rent YTD\n'));
  await upload('Customer and vendor open items', tmp('oi.csv',
    'role,bp_code,reference,document_date,due_date,amount,business_place,profit_centre,text\nvendor,V0001,SKT/1123,2026-11-12,2026-12-27,18500,XYZ-UP,01XZAC,Freight\ncustomer,C0001,XYZ/INV/0981,2026-11-20,2026-12-20,"1,500",XYZ-UP,01XZAC,\n'));
  await upload('Legacy trial balance', tmp('legacy.csv',
    'account_code,balance\n100100,250500\n120100,40000\n110100,1500\n200100,-18500\n300100,-272000\n500100,1500\n999999,-3000\n'));
  await page.waitForTimeout(500);
  log('checks:', (await page.locator('.checks').innerText()).replace(/\n/g, ' | '));
  log('accept enabled before acknowledgement:', await page.getByRole('button', { name: 'Accept and post the load' }).isEnabled());
  await page.screenshot({ path: out('m2-checks'), fullPage: true });

  // 3. delete for reload
  await page.locator('input[placeholder="Reason for deleting"]').fill('Legacy export taken before bank entries were posted');
  await page.getByRole('button', { name: 'Delete for reload' }).click();
  await page.waitForSelector('text=Nothing staged yet');
  log('after delete:', await page.locator('.page-head .badge').innerText());

  // 4. clean reload, accepted
  await upload('GL balances', tmp('gl2.csv',
    'account_code,business_place,profit_centre,cost_centre,balance\n100100,XYZ-UP,01XZAC,,250500\n300100,XYZ-UP,01XZAC,,-250500\n'));
  await upload('Legacy trial balance', tmp('legacy2.csv', 'account_code,balance\n100100,250500\n300100,-250500\n'));
  await page.waitForTimeout(500);
  log('needs acknowledgement:', await page.locator('.ack').count() > 0);
  await page.getByRole('button', { name: 'Accept and post the load' }).click();
  await page.waitForSelector('.page-head .badge.s-posted');
  log('status:', await page.locator('.page-head .badge').innerText(), '|', (await page.locator('.card', { hasText: 'Accepted' }).first().innerText()).replace(/\n/g, ' '));
  await page.screenshot({ path: out('m3-accepted'), fullPage: true });

  // 5. GST series
  await page.locator('.tcode input').fill('FBN1'); await page.locator('.tcode input').press('Enter');
  await page.waitForSelector('h1:has-text("GST document series")');
  await page.waitForSelector('.preview .ok-text');
  log('default proposal:', (await page.locator('.preview').innerText()).replace(/\n/g, ' '));
  await page.getByRole('button', { name: 'Save series' }).click();
  await page.waitForSelector('table.grid tbody tr');
  await page.locator('.series-form select').nth(2).selectOption('DBN');
  await page.locator('.series-form input.mono').fill('INV/2627/9');
  await page.locator('.series-form input[type=number]').fill('4');
  await page.waitForSelector('.preview .bad-text');
  log('collision:', (await page.locator('.preview .bad-text').innerText()).slice(0, 110));
  await page.screenshot({ path: out('m4-collision') });
  await page.locator('.series-form select').nth(3).selectOption('number');
  await page.waitForSelector('.preview .bad-text');
  log('number only on same GSTIN:', (await page.locator('.preview .bad-text').innerText()).slice(0, 90));
  await page.locator('.series-form select').nth(0).selectOption('XYZ-KA');
  await page.locator('.series-form select').nth(2).selectOption('INV');
  await page.locator('.series-form input[type=number]').fill('8');
  await page.waitForSelector('.preview .ok-text');
  await page.getByRole('button', { name: 'Save series' }).click();
  await page.waitForTimeout(800);
  log('series list:', (await page.locator('table.grid tbody').innerText()).replace(/\t/g, ' ').replace(/\n/g, ' | '));
  await page.screenshot({ path: out('m5-series'), fullPage: true });

  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'No page errors');
  await browser.close();
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
