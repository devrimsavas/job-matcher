// Shared mailer. Used by both the alert digests and magic-link login. Reads SMTP
// settings from the environment (Resend in production); when SMTP isn't
// configured it logs the message to the console instead, so local dev works
// without a mail server.
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

function transport(): Transporter | null {
  if (!process.env.SMTP_HOST) return null;
  const port = Number(process.env.SMTP_PORT) || 587;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

/** Send an email. Returns true if actually sent, false if only logged (no SMTP). */
export async function sendMail(msg: { to: string; subject: string; text: string }): Promise<boolean> {
  const t = transport();
  if (!t) {
    console.log(`[mail] SMTP not configured — would email ${msg.to}\n${msg.subject}\n\n${msg.text}\n`);
    return false;
  }
  await t.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to: msg.to, subject: msg.subject, text: msg.text });
  return true;
}
