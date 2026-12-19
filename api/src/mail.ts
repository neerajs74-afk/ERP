/**
 * Outgoing mail. Providers are swappable by configuration:
 *   MAIL_PROVIDER=brevo  Brevo transactional API (BREVO_API_KEY, MAIL_FROM, MAIL_FROM_NAME)
 *   MAIL_PROVIDER=log    keeps messages in memory and logs them (development and tests)
 *   MAIL_PROVIDER=none   (default) nothing is sent; the admin copies the link by hand
 * Amazon SES slots in later as another provider behind the same interface.
 */
export interface MailMessage {
  to: string;
  toName?: string;
  subject: string;
  text: string;
  html: string;
  tags?: string[];
}
export interface Mailer {
  readonly name: string;
  send(m: MailMessage): Promise<{ id?: string }>;
}

export class MailError extends Error {
  constructor(message: string) { super(`ERP-MAIL-001: ${message}`); }
}

/** Brevo: POST https://api.brevo.com/v3/smtp/email with the api-key header. */
export class BrevoMailer implements Mailer {
  readonly name = 'brevo';
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fromName: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(m: MailMessage) {
    const res = await this.fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': this.apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: this.from, name: this.fromName },
        to: [{ email: m.to, ...(m.toName ? { name: m.toName } : {}) }],
        subject: m.subject,
        htmlContent: m.html,
        textContent: m.text,
        ...(m.tags?.length ? { tags: m.tags } : {}),
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      // never echo the API key; Brevo's error body does not contain it
      throw new MailError(`Brevo refused the message (HTTP ${res.status}) ${detail.slice(0, 200)}`);
    }
    const body: any = await res.json().catch(() => ({}));
    return { id: body?.messageId };
  }
}

/** Development / tests: keeps an outbox in memory. */
export class LogMailer implements Mailer {
  readonly name = 'log';
  static outbox: MailMessage[] = [];
  async send(m: MailMessage) {
    LogMailer.outbox.push(m);
    if (process.env.NODE_ENV !== 'test') {
      // eslint-disable-next-line no-console
      console.log(`[mail] to=${m.to} subject="${m.subject}"`);
    }
    return { id: `log-${LogMailer.outbox.length}` };
  }
}

export function mailerFromEnv(): Mailer | null {
  const p = process.env.MAIL_PROVIDER ?? 'none';
  if (p === 'none') return null;
  if (p === 'log') return new LogMailer();
  if (p === 'brevo') {
    const key = process.env.BREVO_API_KEY, from = process.env.MAIL_FROM;
    if (!key || !from) throw new Error('MAIL_PROVIDER=brevo needs BREVO_API_KEY and MAIL_FROM');
    return new BrevoMailer(key, from, process.env.MAIL_FROM_NAME ?? 'ERP');
  }
  throw new Error(`Unknown MAIL_PROVIDER ${p}`);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Invite or reset email. Plain, readable, no tracking images. */
export function setupLinkMail(p: { to: string; name: string; tenantName: string; url: string; purpose: 'invite' | 'reset'; hours: number; issuedBy: string }): MailMessage {
  const invite = p.purpose === 'invite';
  const subject = invite ? `You're invited to ${p.tenantName} on ERP` : `Reset your ERP password`;
  const lead = invite
    ? `${p.issuedBy} has set up an ERP account for you at ${p.tenantName}.`
    : `${p.issuedBy} has issued a password reset for your ERP account at ${p.tenantName}.`;
  const text = [
    `Hello ${p.name},`, '', lead, '',
    `Choose your password here (the link works once and expires in ${p.hours} hours):`, p.url, '',
    invite ? 'If your role needs it, you will also set up an authenticator app on first sign-in.' : 'Your existing sessions have been signed out.',
    '', `If you did not expect this email, ignore it and tell your administrator.`,
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:Segoe UI,Arial,sans-serif;color:#1d2430;line-height:1.5">
<p>Hello ${esc(p.name)},</p>
<p>${esc(lead)}</p>
<p><a href="${esc(p.url)}" style="display:inline-block;background:#1f6feb;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Choose your password</a></p>
<p style="color:#4a5566;font-size:13px">The link works once and expires in ${p.hours} hours. If the button does not work, copy this address:<br>${esc(p.url)}</p>
<p style="color:#4a5566;font-size:13px">${invite ? 'If your role needs it, you will also set up an authenticator app on first sign-in.' : 'Your existing sessions have been signed out.'}</p>
<p style="color:#7a8494;font-size:12px">If you did not expect this email, ignore it and tell your administrator.</p>
</body></html>`;
  return { to: p.to, toName: p.name, subject, text, html, tags: [invite ? 'invite' : 'password-reset'] };
}
