import nodemailer from 'nodemailer';
import type { EmailConfig } from './config.js';
import type { EmailMessage, EmailProvider } from './service.js';

class ConsoleEmailProvider implements EmailProvider {
  constructor(nodeEnv: string) {
    if (nodeEnv !== 'development' && nodeEnv !== 'test')
      throw new Error('Console email is only allowed in development or test.');
  }

  async send({ to, purpose, code }: EmailMessage) {
    console.info('DEVELOPMENT EMAIL VERIFICATION CODE', { to, purpose, code });
  }
}

type SmtpConfig = Extract<EmailConfig, { provider: 'smtp' }>;
type SmtpMessage = {
  from: SmtpConfig['from'];
  to: { name: string; address: string };
  subject: string;
  text: string;
};

export class SmtpEmailProvider implements EmailProvider {
  constructor(
    private readonly config: SmtpConfig,
    private readonly transport: {
      sendMail(message: SmtpMessage): Promise<unknown>;
    } = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: !config.secure,
      auth: { user: config.user, pass: config.password },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    }),
  ) {}

  async send({ to, subject, text }: EmailMessage) {
    await this.transport.sendMail({
      from: this.config.from,
      to: { name: '', address: to },
      subject,
      text,
    });
  }
}

export function createEmailProvider(
  config: EmailConfig,
  nodeEnv: string,
): EmailProvider {
  return config.provider === 'smtp'
    ? new SmtpEmailProvider(config)
    : new ConsoleEmailProvider(nodeEnv);
}
