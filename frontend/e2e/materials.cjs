// Browser walk-through: material types, create a material, add a unit, extend to a plant (dev mode).
// Needs: fresh database (migrations 0001-0007 + seed), API on :3000 with AUTH_MODE=dev, `vite preview` on :4173.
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

  await page.locator('.tcode input').fill('OMS2'); await page.locator('.tcode input').press('Enter');
  await page.waitForSelector('h1:has-text("Material types")');
  log('types listed:', await page.locator('table.grid tbody tr').count());
  await page.screenshot({ path: `${SHOTS}/mm-1-types.png`, fullPage: true });

  await page.locator('.tcode input').fill('MM01'); await page.locator('.tcode input').press('Enter');
  await page.waitForSelector('h1:has-text("Materials")');
  log('materials listed:', await page.locator('.pane-list table tbody tr').count());
  await page.getByRole('button', { name: 'New material' }).click();
  const f = page.locator('.pane-detail form.card');
  await f.locator('select').nth(0).selectOption('ZFRT');
  log('number hint:', await f.locator('.field').nth(1).innerText());
  await f.locator('input').nth(0).fill('Soybean oil 5 L jar');
  await f.locator('input').nth(1).fill('01SO55PJ');
  await f.locator('select').nth(1).selectOption('EA');
  await f.locator('input').nth(2).fill('15079010');
  await f.locator('input').nth(3).fill('4.6'); await f.locator('input').nth(4).fill('4.85');
  await f.locator('input[type=checkbox]').check();
  await f.locator('input').nth(6).fill('270');
  await f.getByRole('button', { name: 'Create material' }).click();
  await page.waitForSelector('text=Material 2000000002 created.');
  await page.waitForSelector('.pane-detail h3:has-text("2000000002")');
  log('created:', await page.locator('.pane-detail h3').first().innerText());

  const units = page.locator('.pane-detail .card', { has: page.locator('h3:has-text("Units")') });
  await units.locator('select').selectOption('CS');
  await units.locator('input').fill('4');
  await units.getByRole('button', { name: 'Add unit' }).click();
  await page.waitForSelector('text=1 CS = 4 EA');
  log('unit added: 1 CS = 4 EA');

  const pl = page.locator('.pane-detail .card', { has: page.locator('h3:has-text("Plants")') });
  await pl.locator('select').nth(0).selectOption('02XZ');
  await pl.locator('select').nth(1).selectOption('F');
  await pl.getByRole('button', { name: 'Save for plant' }).click();
  await page.waitForSelector('text=ERP-MAT-053');
  log('buying finished goods refused: ERP-MAT-053');
  await pl.locator('select').nth(1).selectOption('E');
  await pl.locator('input').first().fill('690');
  await pl.getByRole('button', { name: 'Save for plant' }).click();
  await page.waitForSelector('text=2000000002 saved for plant 02XZ.');
  await page.waitForSelector('text=S ₹690');
  log('plant row:', await pl.locator('tbody tr').first().innerText());
  await page.screenshot({ path: `${SHOTS}/mm-2-material.png`, fullPage: true });

  await signIn('Asha Maker');
  await page.goto(`${BASE}/#/materials?code=2000000000`);
  await page.waitForSelector('.pane-detail h3:has-text("2000000000")');
  log('maker sees create button:', await page.getByRole('button', { name: 'New material' }).count(), '| plant form:', await page.getByRole('button', { name: 'Save for plant' }).count());

  log('page errors:', errors.length ? errors : 'none');
  await browser.close();
  if (errors.length) process.exit(1);
})();
