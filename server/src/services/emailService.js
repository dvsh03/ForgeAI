const nodemailer = require('nodemailer');

/**
 * Resolves the active email delivery provider from environment variables.
 * Priority:
 *  1. Gmail SMTP (GMAIL_USER + GMAIL_APP_PASSWORD)
 *  2. Custom SMTP (SMTP_HOST + SMTP_USER + SMTP_PASS)
 *  3. Resend API (RESEND_API_KEY)
 *  4. Custom Webhook (EMAIL_WEBHOOK_URL)
 *  5. 'in_app' fallback for local development without credentials
 */
function getEmailProvider() {
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    return 'gmail';
  }
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    return 'smtp';
  }
  if (process.env.RESEND_API_KEY) {
    return 'resend';
  }
  if (process.env.EMAIL_WEBHOOK_URL) {
    return 'webhook';
  }
  return 'in_app';
}

function createSmtpTransport() {
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    return nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD.replace(/\s+/g, ''),
      },
    });
  }

  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;

  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

function getFromAddress() {
  if (process.env.EMAIL_FROM) {
    return process.env.EMAIL_FROM;
  }
  if (process.env.GMAIL_USER) {
    return `ForgeAI Control Plane <${process.env.GMAIL_USER}>`;
  }
  if (process.env.SMTP_USER) {
    return `ForgeAI Control Plane <${process.env.SMTP_USER}>`;
  }
  return 'Forge AI <onboarding@resend.dev>';
}

/**
 * Sends an email using the configured provider.
 * Returns { delivery: 'email' | 'webhook' | 'in_app', provider, messageId? }.
 */
async function sendEmail({ to, subject, text, html, webhookPayload = {} }) {
  const provider = getEmailProvider();

  if (provider === 'gmail' || provider === 'smtp') {
    const transporter = createSmtpTransport();
    const info = await transporter.sendMail({
      from: getFromAddress(),
      to,
      subject,
      text,
      html,
    });
    return {
      delivery: 'email',
      provider,
      messageId: info.messageId,
    };
  }

  if (provider === 'resend') {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: getFromAddress(),
        to: [to],
        subject,
        text,
        html,
      }),
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      throw new Error(`Email delivery failed (${res.status}): ${bodyText}`);
    }
    const data = await res.json().catch(() => ({}));
    return {
      delivery: 'email',
      provider: 'resend',
      messageId: data.id || null,
    };
  }

  if (provider === 'webhook') {
    const res = await fetch(process.env.EMAIL_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: to, subject, text, ...webhookPayload }),
    });
    if (!res.ok) {
      throw new Error(`Email webhook failed (${res.status})`);
    }
    return {
      delivery: 'webhook',
      provider: 'webhook',
    };
  }

  return {
    delivery: 'in_app',
    provider: 'in_app',
  };
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildHtmlTemplate({ heading, greeting, bodyLine, code, footerNote }) {
  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #09090b; color: #f4f4f5; padding: 32px; border-radius: 12px; max-width: 520px; margin: 0 auto;">
      <h2 style="margin: 0 0 12px; color: #a78bfa; font-size: 20px;">${escapeHtml(heading)}</h2>
      <p style="margin: 0 0 16px; color: #d4d4d8; font-size: 14px; line-height: 1.5;">${escapeHtml(greeting)}</p>
      <p style="margin: 0 0 20px; color: #d4d4d8; font-size: 14px; line-height: 1.5;">${escapeHtml(bodyLine)}</p>
      <div style="background: #18181b; border: 1px solid #3f3f46; border-radius: 8px; padding: 16px; text-align: center; margin-bottom: 20px;">
        <span style="font-family: monospace; font-size: 24px; font-weight: 700; letter-spacing: 4px; color: #f4f4f5;">${escapeHtml(code)}</span>
      </div>
      <p style="margin: 0; color: #71717a; font-size: 12px; line-height: 1.5;">${escapeHtml(footerNote)}</p>
    </div>
  `.trim();
}

async function sendPasswordResetEmail({ email, name, resetToken, expiresMinutes }) {
  const safeName = name || 'there';
  return sendEmail({
    to: email,
    subject: 'ForgeAI — Password Reset Code',
    text: `Hi ${safeName},\n\nUse this code to reset your ForgeAI password (valid for ${expiresMinutes} minutes):\n\n${resetToken}\n\nIf you did not request this reset, you can safely ignore this email.`,
    html: buildHtmlTemplate({
      heading: 'ForgeAI Password Reset',
      greeting: `Hi ${safeName},`,
      bodyLine: `Use the verification code below to reset your ForgeAI password. This code expires in ${expiresMinutes} minutes.`,
      code: resetToken,
      footerNote: 'If you did not request a password reset, you can safely ignore this email.',
    }),
    webhookPayload: { type: 'password_reset', name: safeName, resetToken, expiresMinutes },
  });
}

async function sendLoginOtpEmail({ email, name, otp, expiresMinutes }) {
  const safeName = name || 'there';
  return sendEmail({
    to: email,
    subject: 'ForgeAI — Your One-Time Login Code',
    text: `Hi ${safeName},\n\nYour ForgeAI one-time login code is:\n\n${otp}\n\nThis code is valid for ${expiresMinutes} minutes. Do not share it with anyone.`,
    html: buildHtmlTemplate({
      heading: 'ForgeAI One-Time Login Code',
      greeting: `Hi ${safeName},`,
      bodyLine: `Enter this 6-digit one-time code to sign in to your ForgeAI Control Plane account. It expires in ${expiresMinutes} minutes.`,
      code: otp,
      footerNote: 'If you did not try to sign in, you can safely ignore this email.',
    }),
    webhookPayload: { type: 'login_otp', name: safeName, otp, expiresMinutes },
  });
}

module.exports = {
  getEmailProvider,
  sendEmail,
  sendPasswordResetEmail,
  sendLoginOtpEmail,
};

