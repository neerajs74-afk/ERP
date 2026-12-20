// Browser walk-through: cost centre catalogue examples, preview and create (dev mode).
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.BASE_URL || 'http://localhost:4173';
const SHOTS = process.env.SHOTS || '/tmp/erp-shots';
fs.mkdirSync(SHOTS, { recursive: true });
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const log = (...a) => console.log('•', ...a);
  await page.goto(BASE); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.getByRole('button', { name: /Farhan Controller/ }).click(); await page.waitForSelector('.who');
  await page.goto(`${BASE}/#/org`); await page.waitForSelector('.tabs');
  await page.getByRole('tab', { name: 'Cost centre catalogue' }).click();
  await page.waitForSelector('.explain');
  log('templates:', await page.locator('table.grid').first().locator('tbody tr').count());
  log('example:', (await page.locator('.explain').innerText()).match(/Example:.*?becomes cost centre \S+/)?.[0]);
  const row = page.locator('.card tr', { hasText: '01XZPE' });
  log('01XZPE would get:', (await row.locator('td').nth(2).innerText()).replace(/\s+/g, ' '));
  await page.screenshot({ path: `${SHOTS}/cat-1.png`, fullPage: true });
  await row.getByRole('button', { name: /^Create \d+$/ }).click();
  await page.waitForSelector('.alert.ok:has-text("cost centres created for 01XZPE")');
  log('result:', await page.locator('.alert.ok').innerText(), '| now:', (await page.locator('.card tr', { hasText: '01XZPE' }).locator('td').nth(2).innerText()).trim());
  log('page errors:', errors.length ? errors : 'none');
  await browser.close(); if (errors.length) process.exit(1);
})();
