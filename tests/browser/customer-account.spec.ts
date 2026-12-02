import 'dotenv/config';
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { buildApp } from '../../src/app.js';
import { createDatabase } from '../../src/db/client.js';
import { customers } from '../../src/db/schema/index.js';
import { readEnv } from '../../src/config/env.js';
import {
  FakeEmailProvider,
  submitBrowserCode,
} from '../helpers/customer-email-fixture.js';

test('customer account pages render across viewports and stay accessible', async ({
  page,
}) => {
  const run = randomUUID();
  const email = `browser-${run}@example.test`;
  const password = 'kata-sandi-browser-123';
  const env = readEnv({
    ...process.env,
    NODE_ENV: 'test',
    PORT: '3012',
    APP_URL: 'http://127.0.0.1:3012',
  });
  const database = createDatabase(env.databaseUrl);
  const mail = new FakeEmailProvider();
  const app = await buildApp(env, {
    database,
    logger: false,
    emailProvider: mail,
  });
  await app.listen({ host: env.host, port: env.port });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const widths = [1440, 1024, 768, 430, 390, 375, 360];
  const checkLayout = async (name: string, path: string, expected: string) => {
    const response = await page.goto(`${env.appUrl}${path}`, {
      waitUntil: 'networkidle',
    });
    expect(response?.status()).toBe(200);
    await expect(page.locator('main h1')).toBeVisible();
    await expect(page.locator('img[alt="LOKKA"]').first()).toHaveAttribute(
      'src',
      '/images/brand/lokka-logo.webp',
    );
    expect(await page.content()).toContain(expected);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/${name}-${page.viewportSize()?.width}.png`,
      fullPage: true,
    });
  };

  try {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await checkLayout('account-login', '/account/login', 'Welcome back');
      await checkLayout(
        'account-register',
        '/id/akun/daftar',
        'Buat akun Anda',
      );
    }

    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${env.appUrl}/account/register`);
    await page.getByLabel('Full name', { exact: true }).fill('Peraga Akun');
    await page.getByLabel('Email address', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password', { exact: true }).fill(password);

    const passwordInput = page.getByLabel('Password', { exact: true });
    const toggle = page
      .locator('.account-field', { has: passwordInput })
      .getByRole('button');
    await toggle.click();
    await expect(passwordInput).toHaveAttribute('type', 'text');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(passwordInput).toHaveAttribute('type', 'password');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    await page.getByRole('button', { name: 'Create account' }).click();
    await submitBrowserCode(page, mail);
    await expect(page).toHaveURL(`${env.appUrl}/account`);

    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await checkLayout('account-home', '/account', 'Peraga Akun');
      await checkLayout('account-profile', '/account/profile', 'Profile');
      await checkLayout('account-password', '/account/password', 'Current');
    }

    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${env.appUrl}/id/akun/profil`);
    await expect(page.locator('main h1')).toHaveText('Profil');
    await page.goto(`${env.appUrl}/account`);
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page).toHaveURL(`${env.appUrl}/account/login`);

    expect(errors).toEqual([]);
  } finally {
    await database.db
      .delete(customers)
      .where(eq(customers.emailNormalized, email.toLowerCase()));
    await app.close();
  }
});

for (const locale of ['en', 'id'] as const) {
  test(`customer registration and later login use email codes in ${locale}`, async ({
    page,
  }) => {
    const id = locale === 'id';
    const home = id ? '/id/akun' : '/account';
    const register = home + (id ? '/daftar' : '/register');
    const login = home + (id ? '/masuk' : '/login');
    const profile = home + (id ? '/profil' : '/profile');
    const verifyEmail = home + (id ? '/verifikasi-email' : '/verify-email');
    const verifyLogin = login + (id ? '/verifikasi' : '/verify');
    const logout = home + (id ? '/keluar' : '/logout');
    const email = `mfa-${randomUUID()}@example.test`;
    const password = 'customer-mfa-browser-password';
    const env = readEnv({
      ...process.env,
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      APP_URL: 'http://127.0.0.1:3012',
    });
    const database = createDatabase(env.databaseUrl);
    const mail = new FakeEmailProvider();
    const app = await buildApp(env, {
      database,
      logger: false,
      emailProvider: mail,
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (response) => {
      if (
        response.status() >= 400 &&
        ['stylesheet', 'script', 'image'].includes(
          response.request().resourceType(),
        )
      )
        errors.push(`${response.status()} ${response.url()}`);
    });
    const cookies = async () =>
      (await page.context().cookies()).map(({ name }) => name);
    const submit = (path: string) =>
      page.locator(`form[action="${path}"] button[type="submit"]`).click();
    const getCustomer = async () =>
      (
        await database.db
          .select()
          .from(customers)
          .where(eq(customers.emailNormalized, email))
      )[0]!;
    try {
      await app.listen({ host: env.host, port: 3012 });
      await page.clock.install();
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(env.appUrl + register);
      for (const [field, value] of Object.entries({
        name: 'MFA Browser',
        email,
        password,
        confirmPassword: password,
      }))
        await page.locator(`main [name="${field}"]`).fill(value);
      await submit(register);
      await expect(page).toHaveURL(env.appUrl + verifyEmail);
      await expect(page.locator('h1')).toHaveText(
        id ? 'Verifikasi email Anda' : 'Verify your email',
      );
      expect(await cookies()).toContain('lokka_customer_verify');
      expect(await cookies()).not.toContain('lokka_customer');
      expect((await getCustomer()).emailVerifiedAt).toBeNull();
      const resend = page.locator('[data-resend-delay-ms]');
      const countdown = id ? 'Kirim ulang kode dalam ' : 'Resend code in ';
      const suffix = id ? ' dtk' : 's';
      await expect(resend).toBeVisible();
      await expect(resend).toBeDisabled();
      await expect(resend).toHaveText(
        new RegExp(`^${countdown}(59|60)${suffix}$`),
      );
      await page.clock.fastForward(30_000);
      await expect(resend).toBeDisabled();
      await expect(resend).toHaveText(
        new RegExp(`^${countdown}(28|29|30)${suffix}$`),
      );
      await page.clock.fastForward(31_000);
      await expect(resend).toBeEnabled();
      await expect(resend).toHaveText(id ? 'Kirim ulang kode' : 'Resend code');
      expect(mail.messages).toHaveLength(1);
      const code = mail.last().code;
      await submitBrowserCode(
        page,
        mail,
        code === '000000' ? '111111' : '000000',
      );
      await expect(page.getByRole('alert')).toContainText(
        id ? 'Kode tidak valid' : 'Invalid code',
      );
      expect(await cookies()).not.toContain('lokka_customer_csrf');
      await submitBrowserCode(page, mail);
      await expect(page).toHaveURL(env.appUrl + home);
      expect((await getCustomer()).emailVerifiedAt).toBeInstanceOf(Date);
      expect(await cookies()).toContain('lokka_customer');
      expect(await cookies()).not.toContain('lokka_customer_verify');
      await submit(logout);
      expect(await cookies()).not.toContain('lokka_customer');
      await page.goto(env.appUrl + profile);
      await expect(page).toHaveURL(
        env.appUrl + login + '?returnTo=' + encodeURIComponent(profile),
      );
      await page.locator('main [name="email"]').fill(email);
      await page.locator('main [name="password"]').fill('incorrect-password');
      await submit(login);
      await expect(page.getByRole('alert')).toBeVisible();
      expect(mail.messages).toHaveLength(1);
      await page.locator('main [name="password"]').fill(password);
      await submit(login);
      await expect(page).toHaveURL(env.appUrl + verifyLogin);
      await expect(page.locator('h1')).toHaveText(
        id ? 'Verifikasi login' : 'Login verification',
      );
      expect(await cookies()).not.toContain('lokka_customer');
      expect(mail.last()).toMatchObject({
        to: email,
        locale,
        purpose: 'LOGIN_VERIFY',
      });
      await submitBrowserCode(page, mail);
      await expect(page).toHaveURL(env.appUrl + profile);
      expect(await cookies()).toContain('lokka_customer_csrf');
      await page.goto(env.appUrl + home);
      await expect(page.locator('main')).toContainText('MFA Browser');
      expect(mail.messages).toHaveLength(2);
      expect(errors).toEqual([]);
    } finally {
      await database.db
        .delete(customers)
        .where(eq(customers.emailNormalized, email));
      await app.close();
    }
  });
}
