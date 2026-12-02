import type { LocaleCode } from '../../i18n/index.js';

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
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

export class EmailService {
  constructor(private readonly provider: EmailProvider) {}

  async sendVerification(input: VerificationEmail): Promise<boolean> {
    const registration = input.purpose === 'REGISTER_VERIFY';
    const indonesian = input.locale === 'id';
    const subject = indonesian
      ? registration
        ? 'Verifikasi email LOKKA Anda'
        : 'Kode verifikasi login LOKKA'
      : registration
        ? 'Verify your LOKKA email'
        : 'Your LOKKA login verification code';
    const intro = indonesian
      ? 'Kode verifikasi LOKKA Anda:'
      : 'Your LOKKA verification code is:';
    const expiry = indonesian
      ? `Kode berlaku selama ${EMAIL_CODE_TTL_MINUTES} menit.`
      : `This code expires in ${EMAIL_CODE_TTL_MINUTES} minutes.`;
    const ignore = indonesian
      ? registration
        ? 'Jika Anda tidak membuat akun LOKKA, abaikan email ini.'
        : 'Jika Anda tidak mencoba masuk ke LOKKA, abaikan email ini.'
      : registration
        ? 'If you did not create a LOKKA account, you can ignore this email.'
        : 'If you did not try to sign in to LOKKA, you can ignore this email.';
    try {
      await this.provider.send({
        ...input,
        subject,
        text: [intro, input.code, expiry, ignore].join('\n\n'),
      });
      return true;
    } catch {
      // Transport errors can contain credentials, addresses or SMTP responses.
      return false;
    }
  }
}
