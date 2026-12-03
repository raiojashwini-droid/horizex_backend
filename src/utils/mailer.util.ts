import nodemailer, { Transporter } from 'nodemailer';

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  attachments?: Array<{ filename: string; path: string }>;
}

let cachedTransporter: Transporter | null = null;
let cachedConfigKey = '';

function getTransporter(): { transporter: Transporter; from: string } {
  const host = (process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT || 465);
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  const from = (process.env.SMTP_FROM || user).trim();

  if (!host || !user || !pass) {
    throw new Error('SMTP is not configured. Please set SMTP_HOST, SMTP_USER, and SMTP_PASS in .env.');
  }

  const key = `${host}:${port}:${user}:${pass}`;
  if (!cachedTransporter || cachedConfigKey !== key) {
    cachedTransporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });
    cachedConfigKey = key;
  }

  return { transporter: cachedTransporter, from };
}

export async function sendMail(options: SendMailOptions): Promise<{ messageId: string }> {
  const { transporter, from } = getTransporter();
  const info = await transporter.sendMail({
    from: from.includes('<') ? from : `Horizex Real Estate <${from}>`,
    to: options.to,
    subject: options.subject,
    html: options.html,
    ...(options.attachments && options.attachments.length > 0 ? { attachments: options.attachments } : {}),
  });
  return { messageId: info.messageId };
}

