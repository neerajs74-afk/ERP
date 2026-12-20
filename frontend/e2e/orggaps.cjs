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
  const all = await codes(); log('cost centres:', all.length);
  assert(all.length === 25, 'seed has 25 cost centres');
  await page.getByLabel('Search the list').fill('admin office');
  const found = await codes(); log('search "admin office":', found.join(' '));
  assert(found.length >= 2 && found.every((c) => /A01$/.test(c)), 'search filters to the admin offices');
  await page.getByLabel('Search the list').fill('02XZ');
  log('search "02XZ":', (await codes()).join(' '));
  assert((await codes()).length === 4, 'four cost centres at the packaging plant');
  await page.getByRole('button', { name: 'Clear' }).click();
  await page.getByRole('button', { name: /^Profit centre/ }).click();
  const asc = await codes(); await page.getByRole('button', { name: /^Profit centre/ }).click(); const desc = await codes();
  log('sorted by profit centre ▲ first:', asc[0], '| ▼ first:', desc[0]);
  assert(asc[0].startsWith('01UVTA') && desc[0].startsWith('03XZAC'), 'sort by profit centre both ways');
  await page.getByRole('button', { name: 'Clear' }).click();
  assert(await page.locator('.gap-banner').count() === 0, 'no banner on a clean seed');

  // an active department ticked on the plant loses its only cost centre -> red gap
  await row('02XZKEB02').getByRole('button', { name: 'Deactivate' }).click(); await page.waitForSelector('.alert.ok:has-text("02XZKEB02 deactivated.")');
  let banner = (await page.locator('.gap-banner').innerText()).replace(/\s+/g, ' '); log('banner:', banner);
  assert(/02XZ Department B .* is ticked but none of the plant's profit centres has an active cost centre/.test(banner), 'department gap in banner');
  assert(await page.locator('.gap-banner .sev-error').count() >= 2, 'red triangle marks');
  const tip = await page.locator('.gap-banner .gap-item .sev-error').first().getAttribute('data-tip'); log('tooltip on the mark:', tip);
  await page.locator('.gap-banner .gap-item .sev-error').first().hover();
  await page.screenshot({ path: `${SHOTS}/gaps-1-banner-tooltip.png` });

  // the last active cost centre of an active profit centre cannot be deactivated
  for (const c of ['02UVACD01', '02UVACE01', '02UVACO01']) {
    await row(c).getByRole('button', { name: 'Deactivate' }).click(); await page.waitForSelector(`.alert.ok:has-text("${c} deactivated.")`);
  }
  await row('02UVACA01').getByRole('button', { name: 'Deactivate' }).click(); await page.waitForSelector('text=ERP-ORG-038');
  log('deactivating 02UVACA01, the last active one, refused: ERP-ORG-038');
  await page.getByRole('tab', { name: 'Profit centres' }).click();
  await page.getByLabel('Show').selectOption('gaps');
  const withGaps = (await codes()).map((c) => c.slice(0, 6)); log('profit centres with gaps:', withGaps.join(' '));
  assert(withGaps.join(' ') === '02UVAC 02XZKE', 'gap filter on profit centres');
  log('tab label:', (await page.getByRole('tab', { name: /Status report/ }).innerText()).replace(/\s+/g, ' '));

  await page.getByRole('tab', { name: /Status report/ }).click(); await page.waitForSelector('text=Organisation status report');
  log('tiles:', (await page.locator('.report-tiles .tile').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).join(' | '));
  log('by entity:', (await page.locator('.report-section').first().locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).join(' | '));
  const reds = await page.locator('table.matrix .sev-error').count(); log('red cells in the department matrix:', reds);
  assert(reds === 4, 'four red cells: 02XZKE B, 02UVAC D E O');
  await page.screenshot({ path: `${SHOTS}/gaps-2-report.png`, fullPage: true });
  await page.getByRole('button', { name: /Gaps \(/ }).click();
  log('issues, gaps only:', (await page.locator('.report-section').last().locator('tbody tr').allInnerTexts()).length);
  await page.getByRole('button', { name: /Information \(/ }).click();
  log('information:', (await page.locator('.report-section').last().locator('tbody tr td:nth-child(6)').allInnerTexts()).join(' | '));

  // fix everything again
  await page.getByRole('tab', { name: 'Cost centres' }).click();
  for (const c of ['02XZKEB02', '02UVACD01', '02UVACE01', '02UVACO01']) {
    await row(c).getByRole('button', { name: 'Activate' }).click(); await page.waitForSelector(`.alert.ok:has-text("${c} activated.")`);
  }
  assert(await page.locator('.gap-banner').count() === 0, 'gaps closed');
  log('all gaps closed; banner gone');

  // plant-specific catalogue entry: B05 Kolhu lines only at 01XZ
  await page.getByRole('button', { name: 'Allocate cost centres' }).click();
  const panel = page.locator('form.edit-panel');
  await panel.locator('select').nth(0).selectOption('02XZKE');
  await panel.locator('select').nth(1).selectOption('B');
  const b05 = (await panel.locator('tr', { hasText: 'B05' }).innerText()).replace(/\s+/g, ' '); log('B05 at 02XZKE:', b05);
  assert(/only for 01XZ/.test(b05) && await panel.getByRole('checkbox', { name: 'Allocate B05' }).isDisabled(), 'B05 locked to 01XZ');
  await panel.locator('select').nth(0).selectOption('01XZTA');
  await panel.locator('select').nth(1).selectOption('B');
  assert(!(await panel.getByRole('checkbox', { name: 'Allocate B05' }).isDisabled()), 'B05 open at 01XZTA');
  log('B05 can be allocated at 01XZTA (same plant, second profit centre)');
  await panel.getByRole('button', { name: 'Cancel' }).click();

  // several profit centres per plant, one primary
  await page.getByRole('tab', { name: 'Profit centres' }).click(); await page.getByLabel('Show').selectOption('');
  log('01XZ profit centres:', (await page.locator('tr', { hasText: '01XZ' }).allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 60)).join(' | '));
  await row('01XZTA').getByRole('button', { name: 'Make primary' }).click(); await page.waitForSelector('.alert.ok:has-text("01XZTA is now the primary profit centre of plant 01XZ.")');
  await row('01XZPE').getByRole('button', { name: 'Make primary' }).click(); await page.waitForSelector('.alert.ok:has-text("01XZPE is now the primary profit centre")');
  log('primary switched to 01XZTA and back');
  await page.getByRole('tab', { name: 'Plants' }).click();
  log('plant 01XZ profit centres:', (await row('01XZ').first().locator('td').nth(5).innerText()).replace(/\s+/g, ' '));

  // top-down structure tree
  await page.getByRole('tab', { name: /Status report/ }).click(); await page.waitForSelector('text=Structure, top down');
  const tree = (await page.locator('ul.tree').innerText()).split('\n').filter(Boolean);
  log('structure tree:', tree.length, 'lines; first:', tree.slice(0, 6).join(' / '));
  await page.screenshot({ path: `${SHOTS}/gaps-3-tree.png`, fullPage: true });
  // deactivating a plant asks first and lists what goes with it
  await page.getByRole('tab', { name: 'Plants' }).click();
  await row('02XZ').first().getByRole('button', { name: 'Deactivate' }).click();
  const dlg = page.getByRole('dialog'); await dlg.waitFor();
  log('deactivate 02XZ:', (await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 220));
  await page.screenshot({ path: `${SHOTS}/gaps-4-deactivate-confirm.png`, fullPage: true });
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  // codes shown alone carry a "?" with their definition
  const marks = await page.locator('.sev-code').count();
  const firstTip = await page.locator('.sev-code').first().getAttribute('data-tip');
  log('code "?" marks on the Plants tab:', marks, '| e.g.', firstTip);
  assert(marks > 10 && /XYZ|UVW/.test(firstTip), 'code definitions shown');
  log('page errors:', errors.length ? errors : 'none');
  await browser.close(); if (errors.length) process.exit(1);
})();
