// Browser walk-through: screen descriptions and the dev user switcher (dev mode).
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.BASE_URL || 'http://localhost:4173';
const SHOTS = process.env.SHOTS || '/tmp/erp-shots';
fs.mkdirSync(SHOTS, { recursive: true });
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const log = (...a) => console.log('•', ...a);
  await page.goto(BASE); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.getByRole('button', { name: /Farhan Controller/ }).click();
  await page.waitForSelector('.who');
  let missing = 0;
  for (const h of ['#/journals', '#/journal/new', '#/inbox', '#/tb', '#/bp?role=vendor', '#/bp?role=customer', '#/periods', '#/migration', '#/series', '#/org', '#/material-groups', '#/materials', '#/material-types']) {
    await page.goto(`${BASE}/${h}`); await page.waitForSelector('.screen-desc');
    const t = await page.locator('.screen-desc').innerText();
    if (t.length < 40) missing++;
  }
  log('screens with a description: 13, too short:', missing);
  await page.goto(`${BASE}/#/materials?code=2000000000`);
  await page.waitForSelector('.pane-detail h3:has-text("2000000000")');
  log('Farhan sees plant form:', await page.getByRole('button', { name: 'Save for plant' }).count());
  const sw = page.locator('select[aria-label="Switch test user"]');
  log('switcher options:', await sw.locator('option').count());
  const asha = await sw.locator('option', { hasText: 'Asha Maker' }).getAttribute('value');
  await sw.selectOption(asha);
  await page.waitForSelector('.who strong:has-text("Asha Maker")');
  await page.waitForSelector('.pane-detail h3:has-text("2000000000")');
  log('after switch: user', await page.locator('.who strong').innerText(), '| still on', await page.evaluate(() => location.hash), '| plant form:', await page.getByRole('button', { name: 'Save for plant' }).count());
  await page.screenshot({ path: `${SHOTS}/dev-switch.png` });
  log('page errors:', errors.length ? errors : 'none');
  await browser.close();
  if (errors.length || missing) process.exit(1);
})();
