import { expect, it, vi } from 'vitest';
import { readEnv } from '../src/config/env.js';
import { readEmailConfig } from '../src/modules/email/config.js';
import {
  createEmailProvider,
  SmtpEmailProvider,
} from '../src/modules/email/providers.js';
import { EmailService } from '../src/modules/email/service.js';
import {
  FakeEmailProvider,
  productionSmtpFixture,
} from './helpers/customer-email-fixture.js';

it('rejects console and incomplete SMTP settings at production startup', () => {
  const env = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://localhost/lokka',
    APP_URL: 'https://lokka.example.test',
  };
  expect(() => readEnv({ ...env, EMAIL_PROVIDER: 'console' })).toThrow(
    /development or test/,
  );
  expect(() => readEnv({ ...env, EMAIL_PROVIDER: 'smtp' })).toThrow(
    /SMTP_HOST/,
  );
  expect(() =>
    readEnv({ ...env, ...productionSmtpFixture, SMTP_PASSWORD: '' }),
  ).toThrow(/SMTP_PASSWORD/);
  expect(() =>
    createEmailProvider({ provider: 'console' }, 'production'),
  ).toThrow();
  expect(readEnv({ ...env, ...productionSmtpFixture }).email.provider).toBe(
    'smtp',
  );
});

it('passes single-recipient branded plain text to a mocked SMTP transport', async () => {
  const config = readEmailConfig(productionSmtpFixture, 'production');
  if (config.provider !== 'smtp') throw new Error('SMTP setup expected');
  const sendMail = vi.fn().mockResolvedValue({
    accepted: ['customer@example.test'],
    rejected: [],
    response: '250 accepted',
    messageId: '<untrusted@example.test>',
  });
  const report = vi.fn();
  const verify = vi.fn().mockResolvedValue(true);
  const smtp = new SmtpEmailProvider(config, { sendMail, verify }, report);
  expect(await smtp.verify()).toBe(true);
  expect(sendMail).not.toHaveBeenCalled();
  const service = new EmailService(smtp);
  expect(
    await service.sendVerification({
      to: 'customer@example.test',
      code: '012345',
      locale: 'id',
      purpose: 'LOGIN_VERIFY',
    }),
  ).toBe(true);
  expect(sendMail).toHaveBeenCalledWith({
    from: { name: 'LOKKA', address: 'lokka@example.test' },
    to: { name: '', address: 'customer@example.test' },
    subject: 'Kode verifikasi login LOKKA',
    text: expect.stringContaining('Kode berlaku selama 10 menit.'),
    messageId: expect.stringMatching(/^<[\da-f-]+@example\.test>$/),
  });
  expect(report).toHaveBeenLastCalledWith(
    'info',
    expect.objectContaining({
      smtpResponseCode: 250,
      deliveryStage: 'accepted',
      acceptedCount: 1,
      rejectedCount: 0,
      messageId: sendMail.mock.calls[0]?.[0].messageId,
    }),
    'Customer verification email accepted by SMTP',
  );
  expect(JSON.stringify(sendMail.mock.calls)).not.toContain(
    productionSmtpFixture.SMTP_PASSWORD,
  );
});

it.each([
  ['EAUTH', 'AUTH PLAIN secret-payload', 535, 'submission_failed'],
  ['ECONNECTION', 'CONN', undefined, 'submission_failed'],
  ['ETIMEDOUT', 'CONN', undefined, 'submission_failed'],
  ['EENVELOPE', 'RCPT TO', 550, 'recipient_rejected'],
] as const)(
  'reports %s using safe SMTP metadata',
  async (code, command, responseCode, deliveryStage) => {
    const config = readEmailConfig(productionSmtpFixture, 'production');
    if (config.provider !== 'smtp') throw new Error('SMTP setup expected');
    const sensitive = 'secret-payload 123321 customer@example.test';
    const error = Object.assign(new Error(sensitive), {
      code,
      command,
      responseCode,
      response: sensitive,
    });
    const report = vi.fn();
    const smtp = new SmtpEmailProvider(
      config,
      {
        sendMail: vi.fn().mockRejectedValue(error),
        verify: vi.fn().mockRejectedValue(error),
      },
      report,
    );
    expect(await smtp.verify()).toBe(false);
    const service = new EmailService(smtp);
    expect(
      await service.sendVerification({
        to: 'customer@example.test',
        code: '123321',
        locale: 'en',
        purpose: 'LOGIN_VERIFY',
      }),
    ).toBe(false);
    expect(report).toHaveBeenLastCalledWith(
      'warn',
      expect.objectContaining({
        errorCode: code,
        smtpCommand: code === 'EAUTH' ? 'AUTH' : command,
        smtpResponseCode: responseCode,
        deliveryStage,
      }),
      expect.any(String),
    );
    for (const value of ['secret-payload', '123321', 'customer@example.test'])
      expect(JSON.stringify(report.mock.calls)).not.toContain(value);
  },
);

it('localizes login messages and suppresses transport exception details', async () => {
  const mail = new FakeEmailProvider();
  const service = new EmailService(mail);
  const message = {
    to: 'customer@example.test',
    code: '012345',
    locale: 'en',
    purpose: 'LOGIN_VERIFY',
  } as const;
  expect(await service.sendVerification(message)).toBe(true);
  expect(mail.last()).toMatchObject({
    ...message,
    subject: 'Your LOKKA login verification code',
    text: expect.stringContaining('This code expires in 10 minutes.'),
  });
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    mail.fail = true;
    expect(await service.sendVerification(message)).toBe(false);
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    consoleError.mockRestore();
  }
});
