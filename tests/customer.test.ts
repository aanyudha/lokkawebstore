import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { commercialDatabase } from './helpers/commercial-database.js';
import { buildApp } from '../src/app.js';
import { readEnv } from '../src/config/env.js';
import {
  customerEmailChallenges as challenges,
  customerSessions,
  customers,
  vendors,
} from '../src/db/schema/index.js';
import { safeReturnPath } from '../src/modules/customer/validation.js';
import { readEmailConfig } from '../src/modules/email/config.js';
import { SmtpEmailProvider } from '../src/modules/email/providers.js';

import { hashToken, token } from '../src/modules/auth/service.js';
import {
  hashCustomerPassword,
  verificationCsrf,
} from '../src/modules/customer/service.js';
import {
  FakeEmailProvider,
  openInjectedVerification,
  productionSmtpFixture,
} from './helpers/customer-email-fixture.js';

const mail = new FakeEmailProvider();
let fixture: Awaited<ReturnType<typeof commercialDatabase>>;
let app: FastifyInstance;
const origin = 'http://127.0.0.1:3000';
const email = 'Pelanggan@Example.test';
const password = 'kata-sandi-verifikasi';

const cookieHeader = (cookies: { name: string; value: string }[]) =>
  cookies
    .filter((c) => c.value)
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

const csrfOf = (cookies: { name: string; value: string }[]) =>
  cookies.find((c) => c.name === 'lokka_customer_csrf')!.value;

async function openRegister(path = '/account/register') {
  const response = await app.inject(path);
  const loginCsrf = response.cookies.find(
    (c) => c.name === 'lokka_customer_login_csrf',
  )!.value;
  return loginCsrf;
}

const wrongCode = (correct: string) =>
  correct === '000000' ? '111111' : '000000';
const db = () => fixture.database.db;

async function register(address: string, path = '/account/register') {
  const csrf = await openRegister(path);
  return app.inject({
    method: 'POST',
    url: path,
    headers: { origin },
    cookies: { lokka_customer_login_csrf: csrf },
    payload: {
      csrf,
      name: 'Pelanggan Uji',
      email: address,
      password,
      confirmPassword: password,
    },
  });
}

async function login(address: string, pass: string, returnTo?: string) {
  const url = '/account/login';
  const csrf = await openRegister(url);
  return app.inject({
    method: 'POST',
    url,
    headers: { origin },
    cookies: { lokka_customer_login_csrf: csrf },
    payload: { csrf, email: address, password: pass, returnTo },
  });
}

const verificationPost = (
  pending: Awaited<ReturnType<typeof openInjectedVerification>>,
  code?: string,
) =>
  app.inject({
    method: 'POST',
    url: code === undefined ? pending.path + '/resend' : pending.path,
    headers: { origin },
    cookies: pending.cookies,
    payload: { csrf: pending.csrf, code },
  });

async function storedCustomer(address: string) {
  const [row] = await db()
    .select()
    .from(customers)
    .where(eq(customers.emailNormalized, address.toLowerCase()));
  return row!;
}

async function storedChallenge(flowToken: string) {
  const [row] = await db()
    .select()
    .from(challenges)
    .where(eq(challenges.flowTokenHash, hashToken(flowToken)));
  return row!;
}
beforeAll(async () => {
  fixture = await commercialDatabase();
  await fixture.database.db
    .insert(vendors)
    .values({ slug: 'lokka', name: 'LOKKA', status: 'active' });
  app = await buildApp(
    readEnv({
      ...process.env,
      DATABASE_URL: fixture.url,
      NODE_ENV: 'test',
      APP_URL: origin,
    }),
    {
      database: { ...fixture.database, close: async () => {} },
      logger: false,
      emailProvider: mail,
    },
  );
}, 30000);

afterAll(async () => {
  await app.close();
  await fixture.cleanup();
});

describe('customer validation helpers', () => {
  it('accepts only same-site account return paths', () => {
    expect(safeReturnPath('/account/profile')).toBe('/account/profile');
    expect(safeReturnPath('/id/akun/profil?x=1')).toBe('/id/akun/profil?x=1');
    expect(safeReturnPath('//evil.test')).toBeNull();
    expect(safeReturnPath('/\\evil.test')).toBeNull();
    expect(safeReturnPath('javascript:alert(1)')).toBeNull();
    expect(safeReturnPath('https://evil.test/account')).toBeNull();
    expect(safeReturnPath('/admin')).toBeNull();
    expect(safeReturnPath('/account/%2e%2e/admin')).toBeNull();
    expect(safeReturnPath('')).toBeNull();
  });
});

describe('customer identity and authentication', () => {
  let sessionCookie = '';
  let csrf = '';

  it('registers a pending customer and consumes email verification atomically', async () => {
    const response = await register(email);
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe('/account/verify-email');
    expect(response.cookies.map(({ name }) => name)).not.toContain(
      'lokka_customer',
    );
    expect(response.cookies.map(({ name }) => name)).not.toContain(
      'lokka_customer_csrf',
    );
    expect(response.headers['set-cookie']).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /lokka_customer_verify=.*Max-Age=600.*HttpOnly.*SameSite=Lax/i,
        ),
      ]),
    );
    const [before] = await db()
      .select({ count: count() })
      .from(customerSessions);
    expect(before!.count).toBe(0);
    const stored = await storedCustomer(email);
    expect(stored.emailVerifiedAt).toBeNull();
    expect(stored.passwordHash).not.toContain(password);
    const pending = await openInjectedVerification(app, response);
    const { code, ...message } = mail.last();
    expect(code).toMatch(/^\d{6}$/);
    expect(message).toMatchObject({
      to: email.toLowerCase(),
      locale: 'en',
      purpose: 'REGISTER_VERIFY',
      subject: 'Verify your LOKKA email',
      text: expect.stringContaining('10 minutes'),
      html: expect.stringContaining('Verify your email'),
    });
    expect(Object.keys(mail.last()).sort()).toEqual([
      'code',
      'html',
      'locale',
      'purpose',
      'subject',
      'text',
      'to',
    ]);
    expect(pending.page.body).toContain('pel***@example.test');
    expect(pending.page.body).not.toContain(email.toLowerCase());
    const row = await storedChallenge(pending.cookies.lokka_customer_verify);
    expect(row.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(row.codeHash).not.toBe(code);
    expect(row.flowTokenHash).not.toBe(pending.cookies.lokka_customer_verify);
    expect((await verificationPost(pending, wrongCode(code))).statusCode).toBe(
      422,
    );
    const outcomes = await Promise.all([
      verificationPost(pending, code),
      verificationPost(pending, code),
    ]);
    expect(outcomes.map((result) => result.statusCode).sort()).toEqual([
      303, 422,
    ]);
    const verified = outcomes.find((result) => result.statusCode === 303)!;
    sessionCookie = cookieHeader(verified.cookies);
    csrf = csrfOf(verified.cookies);
    expect((await storedCustomer(email)).emailVerifiedAt).toBeInstanceOf(Date);
    const [after] = await db()
      .select({ count: count() })
      .from(customerSessions);
    expect(after!.count).toBe(1);
  });

  it('rejects a duplicate email deterministically', async () => {
    const loginCsrf = await openRegister();
    const response = await app.inject({
      method: 'POST',
      url: '/account/register',
      cookies: { lokka_customer_login_csrf: loginCsrf },
      headers: { origin },
      payload: {
        csrf: loginCsrf,
        name: 'Duplicate',
        email: email.toUpperCase(),
        password,
        confirmPassword: password,
      },
    });
    expect(response.statusCode).toBe(422);
  });

  it('requires CSRF and rejects mismatched passwords', async () => {
    const loginCsrf = await openRegister();
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/account/register',
      cookies: { lokka_customer_login_csrf: loginCsrf },
      headers: { origin },
      payload: { name: 'No CSRF', email: 'no-csrf@example.test', password },
    });
    expect(noCsrf.statusCode).toBe(403);

    const loginCsrf2 = await openRegister();
    const mismatch = await app.inject({
      method: 'POST',
      url: '/account/register',
      cookies: { lokka_customer_login_csrf: loginCsrf2 },
      headers: { origin },
      payload: {
        csrf: loginCsrf2,
        name: 'Mismatch',
        email: 'mismatch@example.test',
        password,
        confirmPassword: 'different-password',
      },
    });
    expect(mismatch.statusCode).toBe(422);
  });

  it('serves the account pages to the authenticated session only', async () => {
    const anonymous = await app.inject('/account');
    expect(anonymous.statusCode).toBe(303);
    expect(anonymous.headers.location).toContain('/account/login');

    const home = await app.inject({
      url: '/account',
      headers: { cookie: sessionCookie },
    });
    expect(home.statusCode).toBe(200);
    expect(home.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(home.headers['cache-control']).toContain('no-store');
    expect(home.body).toContain('Pelanggan Uji');

    const storefront = await app.inject({
      url: '/',
      headers: { cookie: sessionCookie },
    });
    expect(storefront.statusCode).toBe(200);
    expect(storefront.body).toContain('/account');
  });

  it('requires a fresh login code and preserves an internal checkout return URL', async () => {
    const sent = mail.messages.length;
    const before = await storedCustomer(email);
    expect((await login(email, 'wrong-password')).statusCode).toBe(401);
    expect((await login('unknown@example.test', password)).statusCode).toBe(
      401,
    );
    expect(mail.messages).toHaveLength(sent);
    const response = await login(
      email.toUpperCase(),
      password,
      '/cart/review?from=cart',
    );
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe('/account/login/verify');
    expect(response.cookies.map(({ name }) => name)).not.toContain(
      'lokka_customer',
    );
    expect((await storedCustomer(email)).lastLoginAt).toEqual(
      before.lastLoginAt,
    );
    const pending = await openInjectedVerification(app, response);
    expect(mail.last().purpose).toBe('LOGIN_VERIFY');
    const verified = await verificationPost(pending, mail.last().code);
    expect(verified.headers.location).toBe('/cart/review?from=cart');
    expect(
      (await storedCustomer(email)).lastLoginAt!.getTime(),
    ).toBeGreaterThan(+before.lastLoginAt!);
    expect((await verificationPost(pending, mail.last().code)).statusCode).toBe(
      422,
    );
    expect((await verificationPost(pending)).statusCode).toBe(422);
    const signedIn = cookieHeader(verified.cookies);
    for (const url of ['/', '/account', '/account/profile']) {
      expect(
        (await app.inject({ url, headers: { cookie: signedIn } })).statusCode,
      ).toBe(200);
    }
    expect(mail.messages).toHaveLength(sent + 1);
  });

  it('rejects external return paths even when supplied directly to the login POST', async () => {
    const address = 'external-return@example.test';
    const registration = await openInjectedVerification(
      app,
      await register(address),
    );
    await verificationPost(registration, mail.last().code);
    const pending = await openInjectedVerification(
      app,
      await login(address, password, 'https://evil.test/steal'),
    );
    expect(
      (await verificationPost(pending, mail.last().code)).headers.location,
    ).toBe('/account');
  });

  it('updates the profile name', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/account/profile',
      cookies: { lokka_customer_csrf: csrf },
      headers: { cookie: sessionCookie, origin },
      payload: { csrf, name: 'Nama Diperbarui' },
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe(
      '/account/profile?status=profileUpdated',
    );
    const page = await app.inject({
      url: '/account/profile?status=profileUpdated',
      headers: { cookie: sessionCookie },
    });
    expect(page.body).toContain('Nama Diperbarui');
  });

  it('changes the password, rotates the session and invalidates the old one', async () => {
    const previousCookie = sessionCookie;
    const response = await app.inject({
      method: 'POST',
      url: '/account/password',
      cookies: { lokka_customer_csrf: csrf },
      headers: { cookie: sessionCookie, origin },
      payload: {
        csrf,
        currentPassword: password,
        newPassword: 'kata-sandi-baru-yang-kuat',
        confirmPassword: 'kata-sandi-baru-yang-kuat',
      },
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe('/account?status=passwordUpdated');
    sessionCookie = cookieHeader(response.cookies);
    csrf = csrfOf(response.cookies);

    const stale = await app.inject({
      url: '/account',
      headers: { cookie: previousCookie },
    });
    expect(stale.statusCode).toBe(303);

    const fresh = await app.inject({
      url: '/account',
      headers: { cookie: sessionCookie },
    });
    expect(fresh.statusCode).toBe(200);
  });

  it('serves the Indonesian account routes', async () => {
    const login = await app.inject('/id/akun/masuk');
    expect(login.statusCode).toBe(200);
    expect(login.body).toContain('Selamat datang kembali');
    const register = await app.inject('/id/akun/daftar');
    expect(register.statusCode).toBe(200);
    expect(register.body).toContain('Buat akun');
  });

  it('logs out and clears the session', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/account/logout',
      cookies: { lokka_customer_csrf: csrf },
      headers: { cookie: sessionCookie, origin },
      payload: { csrf },
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe('/account/login');
    const after = await app.inject({
      url: '/account',
      headers: { cookie: sessionCookie },
    });
    expect(after.statusCode).toBe(303);
  });

  it('keeps customer and admin authentication isolated', async () => {
    const response = await app.inject({
      url: '/admin',
      headers: { cookie: sessionCookie },
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe('/admin/login');
  });
});

describe('customer email verification safeguards', () => {
  it('caps guesses and serializes resend, superseding the previous code', async () => {
    const pending = await openInjectedVerification(
      app,
      await register('attempts@example.test'),
    );
    const previous = mail.last().code;
    const cooldown = await verificationPost(pending);
    expect(cooldown.statusCode).toBe(429);
    expect(Number(cooldown.headers['retry-after'])).toBeGreaterThanOrEqual(59);
    expect(cooldown.body).toMatch(
      /You can request another code in (59|60) seconds/,
    );
    const row = await storedChallenge(pending.cookies.lokka_customer_verify);
    for (let attempt = 0; attempt < 5; attempt++)
      expect(
        (await verificationPost(pending, wrongCode(previous))).statusCode,
      ).toBe(422);
    expect((await verificationPost(pending, previous)).body).toContain(
      'Too many attempts',
    );
    const exhausted = await storedChallenge(
      pending.cookies.lokka_customer_verify,
    );
    expect(exhausted.attemptsRemaining).toBe(0);
    expect(exhausted.consumedAt).toBeInstanceOf(Date);
    await db()
      .update(challenges)
      .set({ lastSentAt: new Date(Date.now() - 61_000) })
      .where(eq(challenges.id, row.id));
    const results = await Promise.all([
      verificationPost(pending),
      verificationPost(pending),
    ]);
    expect(results.map((result) => result.statusCode).sort()).toEqual([
      303, 422,
    ]);
    const renewed = await openInjectedVerification(
      app,
      results.find((result) => result.statusCode === 303)!,
    );
    const code = mail.last().code;
    expect(code).not.toBe(previous);
    expect((await verificationPost(pending, code)).statusCode).toBe(422);
    expect((await verificationPost(renewed, previous)).statusCode).toBe(422);
    expect((await verificationPost(renewed, code)).statusCode).toBe(303);
  });

  it('blocks expired, guessed, mismatched-purpose and cross-customer flows and enforces Origin and CSRF', async () => {
    const a = await openInjectedVerification(
      app,
      await register('expiry@example.test'),
    );
    const codeA = mail.last().code;
    const b = await openInjectedVerification(
      app,
      await register('cross-customer@example.test'),
    );
    const codeB = mail.last().code;
    const guessed = randomBytes(32).toString('hex');
    const forged = await verificationPost(
      {
        ...a,
        cookies: { lokka_customer_verify: guessed },
        csrf: verificationCsrf(guessed),
      },
      codeA,
    );
    expect(forged.statusCode).toBe(422);
    expect(
      (await verificationPost({ ...a, path: '/account/login/verify' }, codeA))
        .statusCode,
    ).toBe(422);
    expect(
      (await verificationPost({ ...a, cookies: b.cookies }, codeA)).statusCode,
    ).toBe(403);
    if (codeA !== codeB)
      expect((await verificationPost(b, codeA)).statusCode).toBe(422);
    for (const suffix of ['', '/resend']) {
      const req = {
        method: 'POST' as const,
        url: a.path + suffix,
        cookies: a.cookies,
      };
      expect(
        (
          await app.inject({
            ...req,
            headers: { origin: 'https://evil.test' },
            payload: { csrf: a.csrf, code: codeA },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            ...req,
            headers: { origin },
            payload: { code: codeA },
          })
        ).statusCode,
      ).toBe(403);
    }
    const row = await storedChallenge(a.cookies.lokka_customer_verify);
    await db()
      .update(challenges)
      .set({
        expiresAt: new Date(Date.now() - 1),
        lastSentAt: new Date(Date.now() - 601_000),
      })
      .where(eq(challenges.id, row.id));
    const expired = await verificationPost(a, codeA);
    expect(expired.statusCode).toBe(422);
    expect(expired.body).toContain('The code has expired');
    expect(
      (await storedCustomer('expiry@example.test')).emailVerifiedAt,
    ).toBeNull();
    const refreshed = await openInjectedVerification(
      app,
      await login('expiry@example.test', password),
    );
    expect(refreshed.path).toBe('/account/verify-email');
    expect(
      (await verificationPost(refreshed, mail.last().code)).statusCode,
    ).toBe(303);
  });

  it('denies and revokes a legacy unverified session and verifies the existing customer on login', async () => {
    const address = 'legacy@example.test';
    const [customer] = await db()
      .insert(customers)
      .values({
        name: 'Legacy customer',
        email: address,
        emailNormalized: address,
        passwordHash: await hashCustomerPassword(password),
      })
      .returning();
    const raw = token();
    const csrf = token();
    await db()
      .insert(customerSessions)
      .values({
        customerId: customer!.id,
        tokenHash: hashToken(raw),
        csrfTokenHash: hashToken(csrf),
        expiresAt: new Date(Date.now() + 60_000),
      });
    const old = { lokka_customer: raw, lokka_customer_csrf: csrf };
    expect(
      (await app.inject({ url: '/account', cookies: old })).statusCode,
    ).toBe(303);
    const pending = await openInjectedVerification(
      app,
      await login(address, password),
    );
    expect(pending.path).toBe('/account/verify-email');
    expect((await verificationPost(pending, mail.last().code)).statusCode).toBe(
      303,
    );
    expect((await storedCustomer(address)).id).toBe(customer!.id);
    expect(
      (await app.inject({ url: '/account', cookies: old })).statusCode,
    ).toBe(303);
  });

  it('preserves a failed delivery for resend and keeps SMTP details out of the response', async () => {
    const address = 'delivery-failure@example.test';
    mail.fail = true;
    let pending;
    try {
      pending = await openInjectedVerification(
        app,
        await register(address, '/id/akun/daftar'),
      );
    } finally {
      mail.fail = false;
    }
    expect(pending.page.body).toContain(
      'Email verifikasi belum berhasil dikirim',
    );
    expect(pending.page.body).not.toContain('Kami telah mengirim kode');
    expect(pending.page.body).toMatch(/Kirim ulang kode dalam (59|60) dtk/);
    expect(pending.page.body).not.toContain('synthetic-smtp-secret');
    const row = await storedChallenge(pending.cookies.lokka_customer_verify);
    expect(row.deliveredAt).toBeNull();
    expect((await storedCustomer(address)).emailVerifiedAt).toBeNull();
    await db()
      .update(challenges)
      .set({ lastSentAt: new Date(Date.now() - 30_000) })
      .where(eq(challenges.id, row.id));
    const early = await verificationPost(pending);
    expect(early.statusCode).toBe(429);
    expect(early.headers['retry-after']).toBe('30');
    expect(early.body).toContain(
      'Anda dapat meminta kode baru dalam 30 detik.',
    );
    expect(early.body).toContain('Email verifikasi belum berhasil dikirim');
    await db()
      .update(challenges)
      .set({ lastSentAt: new Date(Date.now() - 61_000) })
      .where(eq(challenges.id, row.id));
    const resent = await openInjectedVerification(
      app,
      await verificationPost(pending),
    );
    expect(mail.last()).toMatchObject({
      to: address,
      locale: 'id',
      purpose: 'REGISTER_VERIFY',
      subject: 'Verifikasi email LOKKA Anda',
      text: expect.stringContaining('10 menit'),
    });
    expect(
      (await verificationPost(resent, mail.last().code)).headers.location,
    ).toBe('/id/akun');
  });

  it('records delivery only when the mocked relay accepts the intended address', async () => {
    const config = readEmailConfig(productionSmtpFixture, 'test');
    if (config.provider !== 'smtp') throw new Error('SMTP setup expected');
    const transport = {
      verify: vi.fn().mockResolvedValue(true),
      sendMail: vi.fn(),
    };
    const smtpApp = await buildApp(
      readEnv({
        ...process.env,
        DATABASE_URL: fixture.url,
        NODE_ENV: 'test',
        APP_URL: origin,
      }),
      {
        database: { ...fixture.database, close: async () => {} },
        logger: false,
        emailProvider: new SmtpEmailProvider(config, transport),
      },
    );
    try {
      for (const outcome of [
        'accepted',
        'rejected',
        'other',
        'EAUTH',
        'ECONNECTION',
        'ETIMEDOUT',
      ]) {
        const email = `smtp-${outcome.toLowerCase()}@example.test`;
        transport.sendMail.mockReset();
        if (['accepted', 'rejected', 'other'].includes(outcome)) {
          transport.sendMail.mockResolvedValue({
            accepted:
              outcome === 'accepted'
                ? [email]
                : outcome === 'other'
                  ? ['other@example.test']
                  : [],
            rejected: outcome === 'rejected' ? [email] : [],
            response: outcome === 'rejected' ? '550 refused' : '250 accepted',
            messageId: '<ignored@example.test>',
          });
        } else {
          transport.sendMail.mockRejectedValue(
            Object.assign(new Error('private'), { code: outcome }),
          );
        }
        const url = '/account/register';
        const opened = await smtpApp.inject(url);
        const csrf = opened.cookies.find(
          (cookie) => cookie.name === 'lokka_customer_login_csrf',
        )!.value;
        const response = await smtpApp.inject({
          method: 'POST',
          url,
          headers: { origin },
          cookies: { lokka_customer_login_csrf: csrf },
          payload: {
            csrf,
            name: 'SMTP fixture',
            email,
            password,
            confirmPassword: password,
          },
        });
        const pending = await openInjectedVerification(smtpApp, response);
        const row = await storedChallenge(
          pending.cookies.lokka_customer_verify,
        );
        expect(transport.sendMail).toHaveBeenCalledTimes(1);
        expect(Boolean(row.deliveredAt)).toBe(outcome === 'accepted');
        expect(pending.page.body.includes('We sent a code')).toBe(
          outcome === 'accepted',
        );
      }
    } finally {
      await smtpApp.close();
    }
  });
});
