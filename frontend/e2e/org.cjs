// Browser walk-through: organisation structure, cost centre catalogue and generator (dev mode).
// Needs: fresh database (migrations 0001-0005 + seed), API on :3000 with AUTH_MODE=dev, `vite preview` on :4173.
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
  };
  await page.goto(BASE);

  await signIn('Farhan Controller');
  await page.goto(`${BASE}/#/org`);
  await page.waitForSelector('text=Cost centre catalogue');
  log('profit centres:', await page.locator('h2:has-text("Profit centres") + table tbody tr').count());

  const form = page.locator('form.head-form');
  for (const [letter, num, name, segs] of [['A', '01', 'General admin', ''], ['D', '01', 'Accounts', 'P'], ['K', '01', 'Packing line', 'P']]) {
    await form.locator('select').selectOption(letter);
    await form.locator('input').nth(0).fill(num);
    await form.locator('input').nth(1).fill(name);
    await form.locator('input').nth(2).fill(segs);
    await form.getByRole('button', { name: 'Save template' }).click();
    await page.waitForSelector(`text=Template ${letter}${num} saved.`);
  }
  log('templates saved:', await page.locator('h2:has-text("Cost centre catalogue") ~ table').first().locator('tbody tr').count());

  const pe = page.locator('tr', { has: page.locator('a', { hasText: /^01XZPE$/ }) });
  await pe.getByRole('button', { name: 'Create from catalogue' }).click();
  await page.waitForSelector('text=3 cost centres created for 01XZPE.');
  await page.waitForSelector('.card h3:has-text("Cost centres of 01XZPE") + table tbody tr');
  log('generated for PE; rows shown:', await page.locator('.card h3:has-text("Cost centres of 01XZPE") + table tbody tr').count());
  await page.screenshot({ path: `${SHOTS}/org-1-structure.png`, fullPage: true });

  await signIn('Asha Maker');
  await page.goto(`${BASE}/#/org`);
  await page.waitForSelector('text=Cost centre catalogue');
  log('maker sees generator buttons:', await page.getByRole('button', { name: 'Create from catalogue' }).count(), '(expected 0)');
  log('maker sees template form:', await page.locator('form.head-form').count(), '(expected 0)');

  log('page errors:', errors.length ? errors : 'none');
  await browser.close();
  if (errors.length) process.exit(1);
})();
