// Browser walk-through of production sign-in (AUTH_MODE=session) on the synthetic tenant.
// Setup tokens are issued by the test harness:  ui-setup-token-<who>-0123456789
// The passwords below are throwaway test values for the synthetic users on a local database only.
const { chromium } = require('playwright');
const { createHmac } = require('crypto');
const BASE = process.env.BASE_URL || 'http://localhost:4173';
const SHOTS = process.env.SHOTS || '/tmp/erp-shots';
require('fs').mkdirSync(SHOTS, { recursive: true });
const out = (n) => `${SHOTS}/${n}.png`;
const TEST_PW = { maker: 'synthetic tank farm phrase 01', senior: 'synthetic packaging phrase 02' };

// RFC 6238 code, same as the authenticator app would show
function totp(b32) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, v = 0; const bytes = [];
  for (const ch of b32.replace(/\s/g, '')) { v = (v << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { bytes.push((v >>> (bits - 8)) & 255); bits -= 8; } }
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', Buffer.from(bytes)).update(msg).digest(); const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const log = (...a) => console.log('•', ...a);
  const fresh = async () => (await browser.newContext({ viewport: { width: 1280, height: 820 } })).newPage();

  // 1. Maker sets a password from an invite link
  let page = await fresh();
  await page.goto(`${BASE}/#/setup?token=ui-setup-token-maker-0123456789`);
  await page.locator('input[autocomplete=new-password]').nth(0).fill('too short');
  await page.locator('input[autocomplete=new-password]').nth(1).fill('too short');
  await page.getByRole('button', { name: 'Set password' }).click();
  log('short password:', await page.locator('.alert.error').innerText().catch(() => 'browser blocked (minlength)'));
  await page.locator('input[autocomplete=new-password]').nth(0).fill(TEST_PW.maker);
  await page.locator('input[autocomplete=new-password]').nth(1).fill(TEST_PW.maker);
  await page.getByRole('button', { name: 'Set password' }).click();
  await page.waitForSelector('text=Password set');
  await page.screenshot({ path: out('s1-password-set') });
  log('maker password set');

  // 2. Wrong password, then right password (no second factor for an accountant)
  await page.goto(`${BASE}/#/journals`);
  await page.waitForSelector('text=Sign in');
  await page.locator('input[type=email]').fill('maker@abg.test');
  await page.locator('input[type=password]').fill('not my password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('.alert.error');
  await page.screenshot({ path: out('s2-wrong-password') });
  log('wrong password:', await page.locator('.alert.error').innerText());
  await page.locator('input[type=password]').fill(TEST_PW.maker);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('.who');
  log('maker signed in as:', await page.locator('.who strong').innerText(), '| users menu visible:', await page.locator('nav a', { hasText: 'Users' }).count());
  const cookies = await page.context().cookies();
  log('cookie httpOnly:', cookies.find((c) => c.name === 'erp_session')?.httpOnly, '| readable by page script:', await page.evaluate(() => document.cookie.includes('erp_session')));
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForSelector('text=Sign in');
  log('signed out');

  // 3. Senior Approver: password, then authenticator enrolment, then app
  page = await fresh();
  await page.goto(`${BASE}/#/setup?token=ui-setup-token-senior-0123456789`);
  await page.locator('input[autocomplete=new-password]').nth(0).fill(TEST_PW.senior);
  await page.locator('input[autocomplete=new-password]').nth(1).fill(TEST_PW.senior);
  await page.getByRole('button', { name: 'Set password' }).click();
  await page.waitForSelector('text=Password set');
  await page.goto(`${BASE}/#/journals`);
  await page.locator('input[type=email]').fill('senior@abg.test');
  await page.locator('input[type=password]').fill(TEST_PW.senior);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('img[alt^="QR code"]');
  await page.screenshot({ path: out('s3-enroll') });
  const secret = (await page.locator('code.secret').innerText()).replace(/\s/g, '');
  log('enrolment shows QR and key of', secret.length, 'chars');
  await page.locator('input.otp').fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.waitForSelector('.alert.error');
  log('wrong code:', await page.locator('.alert.error').innerText());
  await page.locator('input.otp').fill(totp(secret));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.waitForSelector('.who');
  log('senior signed in as:', await page.locator('.who strong').innerText());

  // 4. Next sign-in asks for the code only
  page = await fresh();
  await page.goto(`${BASE}/#/journals`);
  await page.locator('input[type=email]').fill('senior@abg.test');
  await page.locator('input[type=password]').fill(TEST_PW.senior);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('text=Enter your code');
  await page.screenshot({ path: out('s4-code') });
  await page.locator('input.otp').fill(totp(secret));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.waitForSelector('.who');
  log('second sign-in needed only the code');

  await browser.close();
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
