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

function buildNotificationHtmlTemplate({
  heading,
  greeting,
  paragraphs = [],
  bullets = [],
  ctaLabel = '',
  ctaUrl = '',
  footerNote = '',
}) {
  const safeCtaUrl = /^https?:\/\//i.test(String(ctaUrl || '').trim()) ? ctaUrl.trim() : '';
  const paragraphsHtml = paragraphs
    .map(
      (p) =>
        `<p style="margin: 0 0 14px; color: #d4d4d8; font-size: 14px; line-height: 1.55;">${escapeHtml(p)}</p>`
    )
    .join('\n');
  const bulletsHtml =
    bullets.length > 0
      ? `<ul style="margin: 0 0 18px; padding-left: 18px; color: #e4e4e7; font-size: 13px; line-height: 1.65;">
          ${bullets.map((b) => `<li style="margin-bottom: 6px;">${escapeHtml(b)}</li>`).join('\n')}
        </ul>`
      : '';
  const ctaHtml =
    safeCtaUrl && ctaLabel
      ? `<div style="margin: 22px 0;">
          <a href="${escapeHtml(safeCtaUrl)}" style="display: inline-block; background: #7c3aed; color: #ffffff; text-decoration: none; font-size: 13px; font-weight: 600; padding: 10px 18px; border-radius: 8px;">${escapeHtml(ctaLabel)}</a>
        </div>`
      : '';

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #09090b; color: #f4f4f5; padding: 32px; border-radius: 12px; max-width: 540px; margin: 0 auto; border: 1px solid #27272a;">
      <h2 style="margin: 0 0 14px; color: #a78bfa; font-size: 20px;">${escapeHtml(heading)}</h2>
      <p style="margin: 0 0 16px; color: #f4f4f5; font-size: 14px; font-weight: 600; line-height: 1.5;">${escapeHtml(greeting)}</p>
      ${paragraphsHtml}
      ${bulletsHtml}
      ${ctaHtml}
      <p style="margin: 16px 0 0; color: #71717a; font-size: 12px; line-height: 1.5;">${escapeHtml(footerNote)}</p>
    </div>
  `.trim();
}

async function sendWelcomeEmail({ email, name }) {
  const safeName = name || 'there';
  const appUrl = process.env.CLIENT_URL || 'https://forge-ai-five-lac.vercel.app';
  const bullets = [
    'Create your private, isolated company workspace.',
    'Add your Gemini, Claude, or Groq API keys inside Settings -> Encrypted Secrets Vault.',
    'Hire AI agents, set microcent monthly budgets, and run tasks autonomously on the Kanban board.',
  ];

  return sendEmail({
    to: email,
    subject: 'Welcome to ForgeAI Control Plane!',
    text: `Hi ${safeName},\n\nWelcome to ForgeAI! Your account is ready.\n\nHere is how to launch your autonomous AI workforce:\n- ${bullets.join('\n- ')}\n\nOpen ForgeAI: ${appUrl}\n\nNeed help? Visit your workspace Settings anytime.`,
    html: buildNotificationHtmlTemplate({
      heading: 'Welcome to ForgeAI',
      greeting: `Hi ${safeName},`,
      paragraphs: [
        'Welcome aboard! Your ForgeAI Control Plane account has been created and is ready to orchestrate your AI agents securely.',
        'Here is how to get started in under 2 minutes:',
      ],
      bullets,
      ctaLabel: 'Open ForgeAI Dashboard',
      ctaUrl: appUrl,
      footerNote: 'You received this email because you signed up for a ForgeAI Control Plane account.',
    }),
    webhookPayload: { type: 'welcome_signup', name: safeName, appUrl },
  });
}

async function sendSignInNotificationEmail({ email, name, method = 'Password', ip = '' }) {
  const safeName = name || 'there';
  const appUrl = process.env.CLIENT_URL || 'https://forge-ai-five-lac.vercel.app';
  const signedInAt = new Date().toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
  const bullets = [
    `Sign-in method: ${method}`,
    `Time: ${signedInAt}`,
    ...(ip ? [`Source IP: ${ip}`] : []),
  ];

  return sendEmail({
    to: email,
    subject: 'Welcome back to ForgeAI — Sign-In Confirmation',
    text: `Welcome back, ${safeName}!\n\nYou just signed in to your ForgeAI Control Plane account.\n\nSign-in details:\n- ${bullets.join('\n- ')}\n\nIf this was you, no action is needed. If you do not recognize this sign-in, please reset your password immediately.`,
    html: buildNotificationHtmlTemplate({
      heading: 'Welcome Back to ForgeAI',
      greeting: `Welcome back, ${safeName}!`,
      paragraphs: [
        'You have successfully signed in to your ForgeAI Control Plane workspace.',
      ],
      bullets,
      ctaLabel: 'Go to Workspace',
      ctaUrl: appUrl,
      footerNote: 'If this was not you, please reset your password immediately from the sign-in screen.',
    }),
    webhookPayload: { type: 'signin_notification', name: safeName, method, signedInAt, ip },
  });
}

module.exports = {
  getEmailProvider,
  sendEmail,
  sendPasswordResetEmail,
  sendLoginOtpEmail,
  sendWelcomeEmail,
  sendSignInNotificationEmail,
};

