'use strict';
// Sends email through any SMTP provider (Gmail app password, Fastmail, Postmark, Resend, SES, Mailgun…).
// With no SMTP_HOST set, emails are printed to the server log instead, which is handy for local testing.

let transport = null;
function getTransport() {
  if (!process.env.SMTP_HOST) return null;
  if (!transport) {
    const nodemailer = require('nodemailer');
    const port = Number(process.env.SMTP_PORT) || 587;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  return transport;
}

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function layout({ heading, intro, button, link, footer }) {
  const html = `<!doctype html><html><body style="margin:0;background:#f6f3ee;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1f2a27">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
    <table role="presentation" width="100%" style="max-width:480px;background:#fff;border-radius:16px;padding:28px" cellpadding="0" cellspacing="0">
      <tr><td style="font-weight:700;font-size:18px;color:#2f5d50;padding-bottom:16px">DogTracker</td></tr>
      <tr><td style="font-size:20px;font-weight:700;padding-bottom:10px">${escHtml(heading)}</td></tr>
      <tr><td style="font-size:15px;line-height:1.5;padding-bottom:22px">${escHtml(intro)}</td></tr>
      <tr><td><a href="${escHtml(link)}" style="display:inline-block;background:#2f5d50;color:#fff;text-decoration:none;font-weight:700;padding:14px 22px;border-radius:12px">${escHtml(button)}</a></td></tr>
      <tr><td style="font-size:13px;color:#6b7570;padding-top:22px;line-height:1.5">${escHtml(footer)}</td></tr>
    </table>
  </td></tr></table></body></html>`;
  const text = `${heading}\n\n${intro}\n\n${button}: ${link}\n\n${footer}\n`;
  return { html, text };
}

async function send({ to, subject, ...content }) {
  const { html, text } = layout(content);
  const t = getTransport();
  if (!t) {
    console.log(`\n----- email (SMTP not configured, not sent) -----\nTo: ${to}\nSubject: ${subject}\n\n${text}-------------------------------------------------\n`);
    return;
  }
  await t.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject, text, html });
}

module.exports = { send, enabled: () => !!process.env.SMTP_HOST };
