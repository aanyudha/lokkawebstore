import type { FastifyInstance } from 'fastify';
import type { Page } from '@playwright/test';
import type {
  EmailMessage,
  EmailProvider,
} from '../../src/modules/email/service.js';
import type { CustomerAuth } from '../../src/modules/customer/service.js';

export const productionSmtpFixture = {
  EMAIL_PROVIDER: 'smtp',
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_USER: 'test-user',
  SMTP_PASSWORD: 'synthetic-smtp-secret',
  EMAIL_FROM_ADDRESS: 'lokka@example.test',
};

export class FakeEmailProvider implements EmailProvider {
  readonly messages: EmailMessage[] = [];
  fail = false;

  async send(message: EmailMessage) {
    if (this.fail) throw new Error(productionSmtpFixture.SMTP_PASSWORD);
    this.messages.push(message);
  }

  last() {
    const message = this.messages.at(-1);
    if (!message) throw new Error('Expected a verification email');
    return message;
  }
}

export async function registerVerifiedFixture(
  auth: CustomerAuth,
  input: Parameters<CustomerAuth['register']>[0],
) {
  const pending = await auth.register(input, '/account');
  const session = await auth.verify(
    pending.flowToken,
    pending.purpose,
    pending.code,
    '127.0.0.1',
    'test',
  );
  if (!session || 'error' in session) throw new Error('Fixture OTP failed');
  const identity = await auth.session(session.sessionToken);
  if (!identity) throw new Error('Fixture session missing');
  return { ...session, customer: identity.customer };
}

export async function submitBrowserCode(
  page: Page,
  mail: FakeEmailProvider,
  code?: string,
) {
  const input = page.locator('input[autocomplete="one-time-code"]');
  await input.waitFor();
  await input.fill(code ?? mail.last().code);
  await page
    .locator('form', { has: input })
    .locator('button[type="submit"]')
    .click();
}

export async function openInjectedVerification(
  app: FastifyInstance,
  response: {
    headers: { location?: string };
    cookies: { name: string; value: string }[];
  },
) {
  const path = response.headers.location!;
  const token = response.cookies.find(
    ({ name }) => name === 'lokka_customer_verify',
  )!.value;
  const cookies = { lokka_customer_verify: token };
  const page = await app.inject({ url: path, cookies });
  const csrf = /name="csrf" value="([a-f0-9]{64})"/.exec(page.body)?.[1];
  if (!csrf) throw new Error('Expected a verification form');
  return { path, cookies, csrf, page };
}
