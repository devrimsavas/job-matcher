// Shared mailer for alert digests and magic-link login.
//
// Sends through Resend's HTTP API (https://api.resend.com, port 443) instead of
// SMTP. Many VPS hosts (e.g. netcup) block outbound SMTP ports (25/465/587), which
// makes nodemailer hang; HTTPS is always open, so the HTTP API works everywhere.
//
// Uses RESEND_API_KEY, or falls back to SMTP_PASS (the existing re_... key) so no
// new env var is required. From address comes from RESEND_FROM or SMTP_FROM.

function apiKey(): string | undefined {
  return process.env.RESEND_API_KEY || process.env.SMTP_PASS;
}

function fromAddress(): string {
  return process.env.RESEND_FROM || process.env.SMTP_FROM || 'onboarding@resend.dev';
}

/** Send an email via Resend. Returns true if sent, false if only logged (no key). Throws on API error. */
export async function sendMail(msg: { to: string; subject: string; text: string; html?: string }): Promise<boolean> {
  const key = apiKey();
  if (!key) {
    console.log(`[mail] no RESEND_API_KEY/SMTP_PASS set — would email ${msg.to}\n${msg.subject}\n\n${msg.text}\n`);
    return false;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: fromAddress(), to: [msg.to], subject: msg.subject, text: msg.text, ...(msg.html ? { html: msg.html } : {}) }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Resend API ${res.status}: ${body.slice(0, 300)}`);
  }
  return true;
}
