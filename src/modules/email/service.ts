import type { LocaleCode } from '../../i18n/index.js';
import { verificationEmail } from './templates/verification.js';

export type VerificationPurpose = 'REGISTER_VERIFY' | 'LOGIN_VERIFY';

export const EMAIL_CODE_TTL_MINUTES = 10;

interface VerificationEmail {
  to: string;
  locale: LocaleCode;
  purpose: VerificationPurpose;
  code: string;
}

export interface EmailMessage extends VerificationEmail {
  subject: string;
  text: string;
  html: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

export class EmailService {
  constructor(private readonly provider: EmailProvider) {}

  async sendVerification(input: VerificationEmail): Promise<boolean> {
    const { subject, text, html } = verificationEmail({
      ...input,
      expiryMinutes: EMAIL_CODE_TTL_MINUTES,
    });
    try {
      await this.provider.send({
        ...input,
        subject,
        text,
        html,
      });
      return true;
    } catch {
      // Transport errors can contain credentials, addresses or SMTP responses.
      return false;
    }
  }
}
