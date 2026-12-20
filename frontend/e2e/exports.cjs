// Browser walk-through: every data table offers CSV, Excel and PDF downloads; codes show their definition on hover (dev mode).
const { chromium } = require('playwright');
const fs = require('fs');
const { execSync } = require('child_process');
const BASE = process.env.BASE_URL || 'http://localhost:4173';
const SHOTS = process.env.SHOTS || '/tmp/erp-shots';
const OUT = '/tmp/erp-downloads'; fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
const assert = (ok, msg) => { if (!ok) { console.error('ASSERT FAILED:', msg); process.exit(1); } };
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const log = (...a) => console.log('•', ...a);
  await page.goto(BASE); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.getByRole('button', { name: /Farhan Controller/ }).click(); await page.waitForSelector('.who');
  await page.goto(`${BASE}/#/org`); await page.waitForSelector('.tabs');

  // codes: no "?" badge; the code itself shows the help cursor and the definition
  await page.getByRole('tab', { name: 'Plants' }).click(); await page.waitForSelector('table.grid tbody tr');
  const code = page.locator('.sev-code').first();
  const look = await code.evaluate((el) => ({ text: el.textContent, cursor: getComputedStyle(el).cursor, tip: el.dataset.tip }));
  log('code mark:', JSON.stringify(look));
  assert(!look.text.includes('?') && look.cursor === 'help' && look.tip, 'code shows the help cursor and a definition, no "?" badge');
  await code.hover(); await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/exports-1-code-hover.png`, clip: { x: 240, y: 150, width: 1200, height: 420 } });

  // every table on the page carries the download bar
  const tables = await page.locator('table.grid').count(), bars = await page.locator('.export-bar').count();
  log('plants tab tables / download bars:', tables, '/', bars); assert(tables > 0 && tables === bars, 'every table has downloads');

  // cost centres: search, then download all three formats
  await page.getByRole('tab', { name: 'Cost centres' }).click(); await page.waitForSelector('.list-bar');
  await page.getByLabel('Search the list').fill('02XZ');
  const shown = await page.locator('table.grid tbody tr').count(); log('rows shown after search:', shown);
  const bar = page.locator('.export-bar').first();
  const files = {};
  for (const [label, ext] of [['CSV', 'csv'], ['Excel', 'xlsx'], ['PDF', 'pdf']]) {
    const [dl] = await Promise.all([page.waitForEvent('download'), bar.getByRole('button', { name: label }).click()]);
    const f = `${OUT}/${dl.suggestedFilename()}`; await dl.saveAs(f); files[ext] = f; log(label, '→', dl.suggestedFilename(), fs.statSync(f).size, 'bytes');
    assert(f.endsWith(`.${ext}`), `${label} file name`);
  }
  const csv = fs.readFileSync(files.csv, 'utf8'); const lines = csv.replace(/^\ufeff/, '').trim().split(/\r\n/);
  log('csv header:', lines[0]); log('csv row 1:', lines[1]);
  assert(csv.startsWith('\ufeff') && lines.length === shown + 1, 'CSV has the header and exactly the rows shown');
  assert(!/Edit|Deactivate|History/.test(lines.join('\n')), 'no buttons in the download');
  const x = execSync(`python3 -c "import openpyxl,sys; ws=openpyxl.load_workbook(sys.argv[1]).active; print(ws.max_row, '|', [c.value for c in ws[1]], '|', [c.value for c in ws[2]], '|', ws['A1'].font.b, ws.freeze_panes)" ${files.xlsx}`).toString().trim();
  log('xlsx:', x); assert(x.startsWith(`${shown + 1} |`) && /True A2$/.test(x), 'Excel opens with the same rows, bold frozen header');
  const pdf = fs.readFileSync(files.pdf); const ptxt = execSync(`pdftotext -layout ${files.pdf} - | head -8`).toString();
  log('pdf:', ptxt.replace(/\s+/g, ' ').slice(0, 200)); assert(pdf.slice(0, 5).toString() === '%PDF-' && /Cost centres/i.test(ptxt) && /02XZ/.test(ptxt), 'PDF has title and rows');

  // governance tables too (matrix with selects reads the chosen value)
  await page.getByRole('tab', { name: /Governance/ }).click(); await page.waitForSelector('table.matrix');
  const gbar = page.locator('.grid-wrap', { has: page.locator('table.matrix') }).locator('.export-bar');
  const [dl] = await Promise.all([page.waitForEvent('download'), gbar.getByRole('button', { name: 'CSV' }).click()]);
  const g = `${OUT}/${dl.suggestedFilename()}`; await dl.saveAs(g); const glines = fs.readFileSync(g, 'utf8').trim().split(/\r\n/);
  log('authorities csv:', dl.suggestedFilename(), '|', glines[1]);
  assert(/Second person/.test(glines[1]) && /Single/.test(glines[1]), 'selected authorities exported as text');
  const sbar = page.locator('.grid-wrap', { has: page.locator('th', { hasText: 'Sensitive (second person where set)' }) }).locator('.export-bar');
  const [dl2] = await Promise.all([page.waitForEvent('download'), sbar.getByRole('button', { name: 'CSV' }).click()]);
  const sf = `${OUT}/${dl2.suggestedFilename()}`; await dl2.saveAs(sf); const slines = fs.readFileSync(sf, 'utf8').trim().split(/\r\n/);
  log('sensitive fields csv:', slines[1].slice(0, 140));
  assert(/Code; Short code; Legal name; PAN/.test(slines[1]) && /Contact person; Contact designation/.test(slines[1]), 'tags in one cell are separated by "; "');
  // status shown as a tinted box with the explanation on hover, no icon inside
  const box = page.locator('.sev-box').first();
  const b = await box.evaluate((el) => ({ text: el.textContent, svg: !!el.querySelector('svg'), cursor: getComputedStyle(el).cursor, bg: getComputedStyle(el).backgroundColor, tip: el.dataset.tip }));
  log('status box:', JSON.stringify(b)); assert(!b.svg && b.cursor === 'help' && b.tip && !b.text.includes('?'), 'status box with tooltip, no "?" icon');

  // journals list too
  await page.goto(`${BASE}/#/periods`); await page.waitForSelector('table.grid');
  log('posting periods tables / bars:', await page.locator('table.grid').count(), '/', await page.locator('.export-bar').count());
  log('page errors:', errors.length ? errors.join(' | ') : 'none'); assert(!errors.length, 'no page errors');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
