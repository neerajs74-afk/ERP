// Browser walk-through: group departments, order, availability per legal entity (dev mode).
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
  await page.getByRole('tab', { name: 'Departments' }).click(); await page.waitForSelector('text=Group control.');
  const order = async () => (await page.locator('table.grid tbody tr td:nth-child(2)').allInnerTexts()).join('')
  log('order:', await order(), '| K for UVWL:', await page.getByRole('checkbox', { name: 'K for UVWL' }).isChecked());
  await page.getByRole('button', { name: 'Move B up' }).click(); await page.waitForSelector('.alert.ok:has-text("Order saved.")');
  log('after moving B up:', await order());
  await page.getByRole('checkbox', { name: 'J for UVWL' }).click(); await page.waitForSelector('.alert.ok:has-text("J given to UVWL.")');
  await page.getByRole('checkbox', { name: 'O for UVWL' }).click(); await page.waitForSelector('text=ERP-ORG-036');
  log('withdraw O from UVWL refused (in use): ERP-ORG-036');
  await page.screenshot({ path: `${SHOTS}/dept-1.png`, fullPage: true });
  await page.getByRole('tab', { name: 'Plants' }).click();
  await page.getByRole('button', { name: 'Add plant' }).click();
  const panel = page.locator('form.edit-panel');
  await panel.locator('label.field', { hasText: 'Legal entity' }).locator('select').selectOption('UVWL');
  const offered = await panel.locator('fieldset', { hasText: 'Departments at this plant' }).locator('label.check-item b').allInnerTexts();
  log('departments offered for a UVWL plant:', offered.join(''));
  log('page errors:', errors.length ? errors : 'none');
  await browser.close(); if (errors.length) process.exit(1);
})();
