import {
  FakeEmailProvider,
  submitBrowserCode,
} from '../helpers/customer-email-fixture.js';
import { test, expect, chromium } from '@playwright/test';
import { createServer, request as httpRequest } from 'node:http';
import { randomUUID } from 'node:crypto';
import { storefrontNavigationFixture } from '../helpers/storefront-navigation-fixture.js';
import { buildApp } from '../../src/app.js';
import { readEnv } from '../../src/config/env.js';

test('storefront categories and authenticated customer identity stay consistent on the LAN origin', async () => {
  test.setTimeout(180000);
  const info = test.info();
  const f = await storefrontNavigationFixture();
  const base = 'http://192.168.1.122:3000',
    marker = randomUUID();
  const mail = new FakeEmailProvider();
  const app = await buildApp(
    readEnv({
      ...process.env,
      APP_RUNTIME: 'fastify',
      NODE_ENV: 'test',
      DATABASE_URL: f.url,
      APP_URL: base,
      PORT: '3047',
    }),
    {
      database: { ...f.database, close: async () => {} },
      emailProvider: mail,
      logger: false,
    },
  );
  const proxy = createServer((request, response) => {
    const url = new URL(request.url!);
    if (url.origin !== base) {
      response.writeHead(403);
      response.end();
      return;
    }
    const upstream = httpRequest(
      {
        hostname: '127.0.0.1',
        port: 3047,
        path: url.pathname + url.search,
        method: request.method,
        headers: request.headers,
        agent: false,
      },
      (reply) => {
        response.writeHead(reply.statusCode!, {
          ...reply.headers,
          'x-navigation-qa': marker,
        });
        reply.pipe(response);
      },
    );
    upstream.on('error', () => {
      response.writeHead(502);
      response.end();
    });
    request.pipe(upstream);
  });
  await app.listen({ host: '127.0.0.1', port: 3047 });
  await new Promise<void>((resolve) =>
    proxy.listen(3048, '127.0.0.1', resolve),
  );
  const browser = await chromium.launch({
    channel: process.platform === 'win32' ? 'chrome' : 'chromium',
    headless: true,
    proxy: { server: 'http://127.0.0.1:3048', bypass: '<-loopback>' },
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
  });
  const mobile = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  const errors: string[] = [],
    bad: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico'))
      errors.push(m.text());
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().endsWith('/favicon.ico'))
      bad.push(`${r.status()} ${r.url()}`);
  });
  const go = async (path: string, target = page) => {
    const response = await target.goto(base + path);
    expect(response?.headers()['x-navigation-qa']).toBe(marker);
    expect(response?.status()).toBe(200);
  };
  const account = page.locator('.header-actions > .header-account');
  const categories = page.locator('.main-nav a');
  const mobileSizes = [
    { width: 320, height: 700 },
    { width: 360, height: 800 },
    { width: 375, height: 812 },
    { width: 390, height: 844 },
    { width: 430, height: 932 },
  ];
  async function checkMobileHeader(locale: 'en' | 'id', name?: string) {
    const top = mobile.locator('.header-inner');
    const drawer = mobile.locator('#mobile-drawer');
    const menu = top.getByRole('button', { name: 'Menu' });
    const logo = top.getByRole('link', { name: 'LOKKA' });
    const accountHref =
      locale === 'en'
        ? name
          ? '/account'
          : '/account/login'
        : name
          ? '/id/akun'
          : '/id/akun/masuk';
    const quickAccount = top.getByRole('link', {
      name: locale === 'en' ? 'Account' : 'Akun',
      exact: true,
    });
    const orders = top.getByRole('link', {
      name: locale === 'en' ? 'Orders' : 'Pesanan',
      exact: true,
    });
    const cart = top.getByRole('link', {
      name: locale === 'en' ? 'Cart 0' : 'Keranjang 0',
      exact: true,
    });
    await expect(logo).toBeInViewport({ ratio: 1 });
    await expect(quickAccount).toBeInViewport({ ratio: 1 });
    await expect(quickAccount).toHaveAttribute('href', accountHref);
    await expect(orders).toBeInViewport({ ratio: 1 });
    await expect(orders).toHaveAttribute(
      'href',
      locale === 'en' ? '/account/orders' : '/id/akun/pesanan',
    );
    await expect(cart).toBeInViewport({ ratio: 1 });
    await expect(menu).toBeInViewport({ ratio: 1 });
    await expect(cart).toHaveAttribute(
      'href',
      locale === 'en' ? '/cart' : '/id/keranjang',
    );
    const count = cart.locator('[data-cart-count]');
    await expect(count).toBeInViewport({ ratio: 1 });
    await expect(count).toHaveText('0');
    await expect(top.getByRole('link')).toHaveCount(4);
    await expect(top.locator('.header-account')).toBeHidden();
    await expect(top.locator('.lang-switcher')).toBeHidden();
    const image = logo.getByRole('img');
    const aspectRatio = await image.evaluate(
      (node: HTMLImageElement) => node.naturalWidth / node.naturalHeight,
    );
    const logoBox = (await image.boundingBox())!;
    const accountBox = (await quickAccount.boundingBox())!;
    const ordersBox = (await orders.boundingBox())!;
    const cartBox = (await cart.boundingBox())!;
    const menuBox = (await menu.boundingBox())!;
    expect(logoBox.width / logoBox.height).toBeCloseTo(aspectRatio);
    expect(logoBox.height).toBeGreaterThanOrEqual(26);
    expect(logoBox.x + logoBox.width).toBeLessThanOrEqual(menuBox.x);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(accountBox.x);
    expect(accountBox.x + accountBox.width).toBeLessThanOrEqual(ordersBox.x);
    expect(ordersBox.x + ordersBox.width).toBeLessThanOrEqual(cartBox.x);
    expect(menuBox.width).toBeGreaterThanOrEqual(36);
    expect(menuBox.height).toBeGreaterThanOrEqual(36);
    expect(cartBox.y + cartBox.height / 2).toBeCloseTo(
      menuBox.y + menuBox.height / 2,
      0,
    );
    expect(accountBox.y + accountBox.height / 2).toBeCloseTo(
      menuBox.y + menuBox.height / 2,
      0,
    );
    expect(logoBox.y + logoBox.height / 2).toBeCloseTo(
      menuBox.y + menuBox.height / 2,
      0,
    );
    expect(
      await mobile.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(mobile.viewportSize()!.width);
    await expect(menu).toHaveAttribute('aria-controls', 'mobile-drawer');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    const width = mobile.viewportSize()!.width;
    if (locale === 'en') {
      const audience = name ? 'signed-in' : 'signed-out';
      await mobile.screenshot({
        path: info.outputPath(`header-${width}-${audience}.png`),
      });
    }
    await logo.focus();
    await mobile.keyboard.press('Tab');
    await expect(menu).toBeFocused();
    await mobile.keyboard.press('Tab');
    await expect(quickAccount).toBeFocused();
    await mobile.keyboard.press('Tab');
    await expect(orders).toBeFocused();
    await mobile.keyboard.press('Tab');
    await expect(cart).toBeFocused();
    await menu.press('Enter');
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(drawer).toBeVisible();
    expect(
      await drawer
        .getByRole('link')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href'))),
    ).toEqual([
      ...(locale === 'en'
        ? ['/category/first-category', '/category/ready-to-wear']
        : ['/id/kategori/id-first-category', '/id/kategori/siap-pakai']),
      '/',
      '/id',
    ]);
    await expect(drawer.locator('nav > a')).toHaveCount(2);
    const english = drawer.getByRole('link', { name: 'English', exact: true });
    const indonesian = drawer.getByRole('link', {
      name: 'Bahasa Indonesia',
      exact: true,
    });
    await expect(english).toHaveAttribute('href', '/');
    await expect(indonesian).toHaveAttribute('href', '/id');
    await english.focus();
    await mobile.keyboard.press('Tab');
    await expect(indonesian).toBeFocused();
    if (width === 390 && locale === 'en') {
      const audience = name ? 'signed-in' : 'signed-out';
      await mobile.screenshot({
        path: info.outputPath(`drawer-390-${audience}.png`),
        animations: 'disabled',
      });
    }
    await mobile.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeFocused();
  }
  try {
    await go('/');
    await expect(categories).toHaveText(['First category', 'Ready to Wear']);
    await expect(account).toHaveText('Sign in');
    await expect(account).toHaveAttribute('href', '/account/login');
    await expect(
      page.getByRole('link', { name: 'Cart (0)', exact: true }),
    ).toBeVisible();
    for (const viewport of mobileSizes) {
      await mobile.setViewportSize(viewport);
      await go('/', mobile);
      await checkMobileHeader('en');
      await go('/id', mobile);
      await checkMobileHeader('id');
    }
    await page.screenshot({
      path: 'test-results/navigation-en-logged-out.png',
      fullPage: false,
    });
    await page
      .getByRole('link', { name: 'Explore collections', exact: true })
      .click();
    await expect(page).toHaveURL(base + '/collections');
    await expect(categories).toHaveText(['First category', 'Ready to Wear']);
    await go('/id/collections');
    await expect(page).toHaveURL(base + '/id/koleksi');
    await expect(categories).toHaveText([
      'ID First category',
      'Busana Siap Pakai',
    ]);
    await expect(account).toHaveText('Masuk');
    await go('/account/login');
    await page
      .getByLabel('Email address', { exact: true })
      .fill('diego@example.test');
    await page
      .getByLabel('Password', { exact: true })
      .fill('temporary-customer-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await submitBrowserCode(page, mail);
    await expect(page).toHaveURL(base + '/account');
    await go('/');
    await expect(account).toHaveText('Diego');
    await expect(account).toHaveAttribute('href', '/account');
    await page.screenshot({
      path: 'test-results/navigation-en-logged-in.png',
      fullPage: false,
    });
    await account.click();
    await expect(page).toHaveURL(base + '/account');
    await page
      .locator('.lang-switcher')
      .getByRole('link', { name: 'ID', exact: true })
      .click();
    await expect(page).toHaveURL(base + '/id/akun');
    await expect(account).toHaveText('Diego');
    await expect(account).toHaveAttribute('href', '/id/akun');
    await page
      .locator('.main-nav')
      .getByRole('link', { name: 'Busana Siap Pakai', exact: true })
      .click();
    await expect(page).toHaveURL(base + '/id/kategori/siap-pakai');
    for (const path of [
      '/collections',
      '/category/ready-to-wear',
      `/product/${f.product.slug}`,
      '/id/koleksi',
      '/id/kategori/siap-pakai',
      `/id/produk/${f.product.slug}`,
      '/account/profile',
      '/id/akun/profil',
    ]) {
      await go(path);
      await expect(account).toHaveText('Diego');
      await expect(categories).toHaveCount(2);
    }
    const longName = 'Diego ' + 'Nusantara '.repeat(14).trim();
    await f.auth.updateName(f.customer.customer.id, longName);
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
      { width: 768, height: 1024 },
    ]) {
      await page.setViewportSize(viewport);
      for (const path of ['/', '/id']) {
        await go(path);
        await expect(account).toHaveText(longName);
        await expect(account).toHaveAttribute('title', longName);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        const nameBox = (await account.boundingBox())!,
          languageBox = (await page.locator('.lang-switcher').boundingBox())!;
        expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(languageBox.x);
        expect(
          await account.evaluate((el) => getComputedStyle(el).textOverflow),
        ).toBe('ellipsis');
        await expect(account).toBeVisible();
        await expect(
          page.locator('.lang-switcher').getByRole('link'),
        ).toHaveCount(2);
        await expect(page.locator('[data-menu-toggle]')).toBeHidden();
      }
      await page.screenshot({
        path: info.outputPath(`header-${viewport.width}.png`),
        fullPage: false,
      });
    }
    await mobile.context().addCookies(await page.context().cookies());
    for (const viewport of mobileSizes) {
      await mobile.setViewportSize(viewport);
      await go('/', mobile);
      await checkMobileHeader('en', longName);
      await go('/id', mobile);
      await checkMobileHeader('id', longName);
    }
    expect(errors).toEqual([]);
    expect(bad).toEqual([]);
  } finally {
    await browser.close();
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    await app.close();
    await f.cleanup();
  }
});
