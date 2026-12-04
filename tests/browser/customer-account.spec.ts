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
}, info) => {
  test.setTimeout(120000);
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

  const viewports = [
    { width: 320, height: 700 },
    { width: 360, height: 800 },
    { width: 390, height: 844 },
    { width: 430, height: 932 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ];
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
      path: info.outputPath(`${name}-${page.viewportSize()?.width}.png`),
      fullPage: true,
    });
  };

  try {
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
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

    const nav = page.getByRole('navigation', { name: 'Account navigation' });
    const orders = nav.getByRole('link', { name: 'Orders', exact: true });
    const shopping = nav.getByRole('link', {
      name: 'Continue shopping',
      exact: true,
    });
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await checkLayout('account-home', '/account', 'Peraga Akun');
      await expect(
        nav.getByRole('link', { name: 'Account', exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      await expect(orders).toHaveAttribute('href', '/account/orders');
      await expect(shopping).toHaveAttribute('href', '/collections');
      await expect(
        nav.getByRole('link', { name: 'View orders', exact: true }),
      ).toBeInViewport({ ratio: 1 });
      await expect(shopping).toBeInViewport({ ratio: 1 });
      await checkLayout('account-profile', '/account/profile', 'Profile');
      await expect(nav.locator('[aria-current="location"]')).toHaveText(
        'Account',
      );
      await checkLayout('account-password', '/account/password', 'Current');
      await expect(nav.locator('[aria-current="location"]')).toHaveText(
        'Account',
      );
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await checkLayout('account-home-id', '/id/akun', 'Halo, Peraga Akun');
    const idNav = page.getByRole('navigation', { name: 'Navigasi akun' });
    await expect(
      idNav.getByRole('link', { name: 'Lihat pesanan' }),
    ).toBeInViewport({ ratio: 1 });
    const idShopping = idNav.getByRole('link', { name: 'Lanjut belanja' });
    await expect(idShopping).toHaveAttribute('href', '/id/koleksi');
    await idNav.getByRole('link', { name: 'Lihat pesanan' }).click();
    await expect(page).toHaveURL(env.appUrl + '/id/akun/pesanan');
    await expect(idNav.locator('[aria-current="page"]')).toHaveText('Pesanan');
    await expect(
      page.getByRole('heading', { name: 'Belum ada pesanan' }),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath('account-orders-empty-390.png'),
      fullPage: true,
    });
    await page
      .getByRole('link', { name: 'Jelajahi koleksi', exact: true })
      .click();
    await expect(page).toHaveURL(env.appUrl + '/id/koleksi');

    await page.goto(`${env.appUrl}/id/akun/profil`);
    await expect(page.locator('main h1')).toHaveText('Profil');
    await expect(idNav.locator('[aria-current="location"]')).toHaveText('Akun');
    await page.getByLabel('Nama lengkap').fill('Peraga LOKKA');
    await page.getByRole('button', { name: 'Simpan perubahan' }).click();
    await expect(page.getByRole('status')).toContainText(
      'Profil Anda telah diperbarui.',
    );
    await page.goto(`${env.appUrl}/account/password`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Security',
    );
    await page.getByLabel('Current password', { exact: true }).fill(password);
    await page
      .getByLabel('New password', { exact: true })
      .fill(password + '-new');
    await page
      .getByLabel('Confirm new password', { exact: true })
      .fill(password + '-new');
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page).toHaveURL(
      new RegExp('/account\\?status=passwordUpdated$'),
    );
    await expect(
      page.getByRole('heading', { name: 'Hello, Peraga LOKKA' }),
    ).toBeVisible();
    const activeAccount = nav.getByRole('link', {
      name: 'Account',
      exact: true,
    });
    await activeAccount.focus();
    await page.keyboard.press('Tab');
    await expect(orders).toBeFocused();
    await expect(orders).toHaveCSS('outline-style', 'solid');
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
