// Browser walk-through: list search / filter / sort, cost centre gaps and the status report (dev mode).
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.BASE_URL || 'http://localhost:4173';
const SHOTS = process.env.SHOTS || '/tmp/erp-shots';
fs.mkdirSync(SHOTS, { recursive: true });
const assert = (ok, msg) => { if (!ok) { console.error('ASSERT FAILED:', msg); process.exit(1); } };
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const log = (...a) => console.log('•', ...a);
  await page.goto(BASE); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.getByRole('button', { name: /Farhan Controller/ }).click(); await page.waitForSelector('.who');
  await page.goto(`${BASE}/#/org`); await page.waitForSelector('.tabs');
  const codes = async () => (await page.locator('table.grid tbody tr td:first-child').allInnerTexts()).map((t) => t.replace(/\s+/g, ''))
  const row = (code) => page.locator('table.grid tbody tr', { hasText: code })

  await page.getByRole('tab', { name: 'Cost centres' }).click(); await page.waitForSelector('.list-bar');
  const all = await codes(); log('cost centres:', all.length, all.join(' '));
  assert(all.length === 11, 'seed has 11 cost centres');
  await page.getByLabel('Search the list').fill('admin office');
  const found = await codes(); log('search "admin office":', found.join(' '));
  assert(found.length >= 2 && found.every((c) => /A01$/.test(c)), 'search filters to the admin offices');
  await page.getByLabel('Search the list').fill('02XZ');
  log('search "02XZ":', (await codes()).join(' '));
  assert((await codes()).length === 3, 'three cost centres at the packaging plant');
  await page.getByRole('button', { name: 'Clear' }).click();
  await page.getByRole('button', { name: /^Profit centre/ }).click();
  const asc = await codes(); await page.getByRole('button', { name: /^Profit centre/ }).click(); const desc = await codes();
  log('sorted by profit centre ▲ first:', asc[0], '| ▼ first:', desc[0]);
  assert(asc[0].startsWith('01UVTA') && desc[0].startsWith('03XZAC'), 'sort by profit centre both ways');
  await page.screenshot({ path: `${SHOTS}/gaps-1-cc-sorted.png`, fullPage: true });

  // the last active cost centre of an active profit centre cannot be deactivated
  await page.getByRole('button', { name: 'Clear' }).click();
  await row('02UVACA01').getByRole('button', { name: 'Deactivate' }).click(); await page.waitForSelector('text=ERP-ORG-038');
  log('deactivating 02UVACA01 refused: ERP-ORG-038');
  // profit centre off, then its cost centre off, then the profit centre on again -> gap
  await page.getByRole('tab', { name: 'Profit centres' }).click();
  await row('02UVAC').getByRole('button', { name: 'Deactivate' }).click(); await page.waitForSelector('.alert.ok:has-text("02UVAC deactivated.")');
  await page.getByRole('tab', { name: 'Cost centres' }).click();
  await row('02UVACA01').getByRole('button', { name: 'Deactivate' }).click(); await page.waitForSelector('.alert.ok:has-text("02UVACA01 deactivated.")');
  await page.getByRole('tab', { name: 'Profit centres' }).click();
  await row('02UVAC').getByRole('button', { name: 'Activate' }).click(); await page.waitForSelector('.alert.ok:has-text("02UVAC activated.")');
  const banner = await page.locator('.gap-banner').innerText(); log('gap banner:', banner.replace(/\s+/g, ' '));
  assert(/02UVAC/.test(banner) && /Only inactive cost centres/.test(banner), 'gap banner names 02UVAC');
  await page.getByLabel('Show').selectOption('gaps');
  log('profit centres without an active cost centre:', (await codes()).join(' '));
  assert((await codes()).length === 1, 'gap filter shows one profit centre');
  await page.screenshot({ path: `${SHOTS}/gaps-2-pc-banner.png`, fullPage: true });

  const tab = await page.getByRole('tab', { name: /Status report/ }).innerText(); log('tab label:', tab.replace(/\s+/g, ' '));
  await page.getByRole('tab', { name: /Status report/ }).click(); await page.waitForSelector('text=Cost centre coverage by profit centre');
  log('tiles:', (await page.locator('.report-tiles .tile').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).join(' | '));
  log('02UVAC row:', (await row('02UVAC').first().innerText()).replace(/\s+/g, ' '));
  await page.screenshot({ path: `${SHOTS}/gaps-3-report.png`, fullPage: true });

  // fix it from the cost centre tab: reactivate the cost centre
  await page.getByRole('tab', { name: 'Cost centres' }).click();
  await row('02UVACA01').getByRole('button', { name: 'Activate' }).click(); await page.waitForSelector('.alert.ok:has-text("02UVACA01 activated.")');
  assert(await page.locator('.gap-banner').count() === 0, 'gap closed');
  log('gap closed after reactivating 02UVACA01; banner gone');
  log('page errors:', errors.length ? errors : 'none');
  await browser.close(); if (errors.length) process.exit(1);
})();
