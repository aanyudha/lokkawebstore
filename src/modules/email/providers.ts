import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { domainToASCII } from 'node:url';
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
  html: string;
  messageId: string;
};

type SmtpResult = {
  accepted: string[];
  rejected: string[];
  response: string;
  messageId: string;
  rejectedErrors?: unknown[];
};

export type SmtpReporter = (
  level: 'info' | 'warn',
  fields: Record<string, string | number | boolean | undefined>,
  message: string,
) => void;

const smtpCodes = new Set([
  'EAUTH',
  'ECONNECTION',
  'ETIMEDOUT',
  'ESOCKET',
  'EDNS',
  'ETLS',
  'EENVELOPE',
  'EMESSAGE',
  'EPROTOCOL',
  'ECERTIFICATE',
]);
const smtpCommands = new Set([
  'CONN',
  'EHLO',
  'HELO',
  'STARTTLS',
  'AUTH',
  'MAIL FROM',
  'RCPT TO',
  'DATA',
  'API',
]);

function responseCode(value: unknown) {
  const code =
    typeof value === 'string'
      ? Number(/^([2-5]\d{2})(?:[ -]|$)/.exec(value)?.[1])
      : value;
  return typeof code === 'number' &&
    Number.isInteger(code) &&
    code >= 200 &&
    code <= 599
    ? code
    : undefined;
}

function smtpError(error: unknown) {
  const err = error as {
    code?: string;
    command?: string;
    response?: string;
    responseCode?: number;
  } | null;
  const command =
    typeof err?.command === 'string' && /^AUTH(?: |$)/.test(err.command)
      ? 'AUTH'
      : err?.command;
  return {
    errorCode: err?.code && smtpCodes.has(err.code) ? err.code : 'SMTP_ERROR',
    smtpCommand: command && smtpCommands.has(command) ? command : undefined,
    smtpResponseCode:
      responseCode(err?.responseCode) ?? responseCode(err?.response),
  };
}

function envelopeAddress(address: string) {
  const separator = address.lastIndexOf('@');
  return (
    address.slice(0, separator + 1) +
    domainToASCII(address.slice(separator + 1)).toLowerCase()
  );
}

export class SmtpEmailProvider implements EmailProvider {
  constructor(
    private readonly config: SmtpConfig,
    private readonly transport: {
      sendMail(message: SmtpMessage): Promise<SmtpResult>;
      verify(): Promise<boolean>;
    } = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: !config.secure,
      auth: { user: config.user, pass: config.password },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      dnsTimeout: 10_000,
    }),
    private readonly report: SmtpReporter = () => {},
  ) {}

  private get endpoint() {
    return {
      provider: 'smtp',
      smtpHost: this.config.host,
      smtpPort: this.config.port,
      smtpSecure: this.config.secure,
    };
  }

  async verify() {
    try {
      if (!(await this.transport.verify()))
        throw new Error('SMTP verification failed');
    } catch (error) {
      this.report(
        'warn',
        {
          ...this.endpoint,
          ...smtpError(error),
          deliveryStage: 'transport_verify',
        },
        'SMTP transport verification failed',
      );
      return false;
    }
    this.report(
      'info',
      {
        ...this.endpoint,
        deliveryStage: 'transport_verified',
        connectionVerified: true,
        tlsVerified: true,
        authenticationVerified: true,
      },
      'SMTP transport verified',
    );
    return true;
  }

  async send({ to, subject, text, html }: EmailMessage) {
    const domain = domainToASCII(this.config.from.address.split('@')[1] ?? '');
    const messageId = `<${randomUUID()}@${domain || 'lokka.invalid'}>`;
    let result: SmtpResult;
    try {
      result = await this.transport.sendMail({
        from: this.config.from,
        to: { name: '', address: to },
        subject,
        text,
        html,
        messageId,
      });
    } catch (error) {
      const details = smtpError(error);
      const deliveryStage =
        details.smtpCommand === 'RCPT TO'
          ? 'recipient_rejected'
          : 'submission_failed';
      this.report(
        'warn',
        { ...this.endpoint, ...details, deliveryStage, messageId },
        'Customer verification email submission failed',
      );
      // eslint-disable-next-line preserve-caught-error -- SMTP errors may carry credentials or raw replies.
      throw new Error('SMTP submission failed');
    }
    const recipient = envelopeAddress(to);
    const matches = (address: string) => envelopeAddress(address) === recipient;
    const rejected = result.rejected.some(matches);
    const accepted = result.accepted.some(matches) && !rejected;
    const rejection = rejected
      ? smtpError(result.rejectedErrors?.[result.rejected.findIndex(matches)])
      : null;
    this.report(
      accepted ? 'info' : 'warn',
      {
        ...this.endpoint,
        messageId:
          result.messageId === messageId ? result.messageId : messageId,
        smtpResponseCode:
          rejection?.smtpResponseCode ?? responseCode(result.response),
        acceptedCount: result.accepted.length,
        rejectedCount: result.rejected.length,
        deliveryStage: accepted
          ? 'accepted'
          : rejected
            ? 'recipient_rejected'
            : 'recipient_not_accepted',
      },
      accepted
        ? 'Customer verification email accepted by SMTP'
        : 'Customer verification email was not accepted by SMTP',
    );
    if (!accepted) throw new Error('SMTP recipient was not accepted');
  }
}

export function createEmailProvider(
  config: EmailConfig,
  nodeEnv: string,
  report?: SmtpReporter,
): EmailProvider {
  return config.provider === 'smtp'
    ? new SmtpEmailProvider(config, undefined, report)
    : new ConsoleEmailProvider(nodeEnv);
}
