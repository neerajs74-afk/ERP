// Browser walk-through: cost centre definitions, plant departments and suggested cost centres (dev mode).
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
  const panel = page.locator('form.edit-panel');
  await page.goto(BASE); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.getByRole('button', { name: /Farhan Controller/ }).click(); await page.waitForSelector('.who');
  await page.goto(`${BASE}/#/org`); await page.waitForSelector('.tabs');

  // catalogue: definitions and functions
  await page.getByRole('tab', { name: 'Cost centre catalogue' }).click(); await page.waitForSelector('.explain');
  log('example:', (await page.locator('.explain').innerText()).match(/Example:.*$/m)?.[0]);
  const k01 = page.locator('table.grid').first().locator('tr', { hasText: 'K01' });
  log('K01:', (await k01.innerText()).replace(/\s+/g, ' ').slice(0, 160));

  // plants: departments and suggestions
  await page.getByRole('tab', { name: 'Plants' }).click();
  log('02XZ departments:', (await page.locator('tr', { hasText: '02XZ' }).first().locator('td').nth(6).innerText()).replace(/\s+/g, ' '));
  await page.locator('tr', { hasText: '02XZ' }).first().getByRole('button', { name: 'Cost centres' }).click();
  await page.waitForSelector('form.edit-panel table');
  log('suggested for 02XZ:', (await panel.locator('tbody tr').count()), 'rows; button:', await panel.getByRole('button', { name: /Create selected/ }).innerText());
  await panel.getByRole('checkbox', { name: 'Create 02XZKEB04' }).uncheck();
  await panel.getByRole('checkbox', { name: 'Create 02XZKEH03' }).uncheck();
  await page.screenshot({ path: `${SHOTS}/cc-1-suggest.png`, fullPage: true });
  await panel.getByRole('button', { name: /Create selected/ }).click();
  await page.waitForSelector('.alert.ok:has-text("cost centres created for plant 02XZ")');
  log('result:', await page.locator('.alert.ok').innerText());

  // new plant: departments pre-filled from the function
  await page.getByRole('button', { name: 'Add plant' }).click();
  await panel.locator('label.field', { hasText: 'Function' }).locator('select').selectOption('HOF');
  await page.waitForTimeout(600);
  log('HOF default departments:', (await panel.locator('fieldset', { hasText: 'Departments at this plant' }).locator('input:checked').count()));
  await panel.getByRole('button', { name: 'Cancel' }).click();

  // cost centres: code anatomy and definitions
  await page.getByRole('tab', { name: 'Cost centres' }).click();
  const r = page.locator('tr', { hasText: '02XZKEK01' });
  log('02XZKEK01 parts:', await r.locator('.cc-code .seg').evaluateAll((els) => els.map((e) => `${e.textContent}=${e.title}`).join(' | ')));
  log('definition:', await r.locator('td').nth(1).locator('.muted').innerText());
  await page.screenshot({ path: `${SHOTS}/cc-2-list.png`, fullPage: true });
  log('page errors:', errors.length ? errors : 'none');
  await browser.close(); if (errors.length) process.exit(1);
})();
