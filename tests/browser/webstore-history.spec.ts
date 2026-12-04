import { submitBrowserCode } from '../helpers/customer-email-fixture.js';
import { expect, test } from '@playwright/test';
import {
  historyBase,
  orderHistoryFixture,
} from '../helpers/order-history-fixture.js';

test('customer history filters, paginates and shows payment and delivery facts privately', async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const fixture = await orderHistoryFixture(async () => {
    throw new Error('Browsing requested payment transport');
  });
  const errors: string[] = [];
  const failedResponses: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      message.text().includes('Content Security Policy')
    )
      errors.push(message.text());
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().endsWith('/favicon.ico'))
      failedResponses.push(response.url());
  });
  const history = historyBase + '/account/orders';
  const foreign = history + '/' + fixture.foreign.orderNumber;
  try {
    await fixture.app.listen({ host: '127.0.0.1', port: 3057 });
    const before = await fixture.accountingRows();
    await page.goto(history);
    await page
      .getByLabel('Email address', { exact: true })
      .fill(fixture.customer.customer.email);
    await page
      .getByLabel('Password', { exact: true })
      .fill('temporary-customer-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await submitBrowserCode(page, fixture.mail);
    await expect(page).toHaveURL(history);
    const cards = page.locator('[data-history-order]');
    const card = (number: string) =>
      cards.filter({ has: page.getByRole('heading', { name: number }) });
    await expect(cards).toHaveCount(12);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Orders');
    const nav = page.getByRole('navigation', { name: 'Account navigation' });
    await expect(nav.locator('[aria-current="page"]')).toHaveText('Orders');
    await expect(
      nav.getByRole('link', { name: 'Account', exact: true }),
    ).toHaveAttribute('href', '/account');
    await expect(
      nav.getByRole('link', { name: 'Continue shopping' }),
    ).toHaveAttribute('href', '/collections');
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
    async function checkWidths(screen: string) {
      for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(viewport.width);
        await expect(
          nav.getByRole('link', { name: 'Continue shopping' }),
        ).toBeInViewport({ ratio: 1 });
        const heading = page
          .getByRole('heading', { level: screen === 'orders' ? 2 : 1 })
          .first();
        await expect(heading).toBeInViewport({ ratio: 1 });
        if (screen === 'order-detail') {
          const items = page.locator('.shop-table-wrap');
          expect(
            await items.evaluate(
              (node) => node.scrollWidth <= node.clientWidth,
            ),
          ).toBe(true);
        }
        if ([320, 390, 1440].includes(viewport.width)) {
          await page.screenshot({
            path: info.outputPath(`${screen}-${viewport.width}.png`),
          });
        }
      }
    }
    await checkWidths('orders');
    await page.setViewportSize({ width: 390, height: 844 });
    async function filter(value: string) {
      await page
        .getByLabel('Order status', { exact: true })
        .selectOption(value);
      await page
        .getByRole('button', { name: 'Apply filter', exact: true })
        .click();
    }
    await filter('waiting');
    await page.getByRole('link', { name: 'Next page' }).click();
    await expect(page).toHaveURL(history + '?status=waiting&page=2');
    await expect(page.getByLabel('Order status', { exact: true })).toHaveValue(
      'waiting',
    );
    await expect(cards).toHaveCount(4);
    await expect(
      card(fixture.pending.orderNumber).locator('[data-item-count]'),
    ).toHaveText('3');
    await expect(card(fixture.pending.orderNumber)).toContainText('Rp170,000');
    await card(fixture.pending.orderNumber)
      .getByRole('link', { name: /View order/i })
      .click();
    await expect(page.locator('[data-order-status]')).toHaveText(
      'Waiting for payment',
    );
    await expect(nav.locator('[aria-current="location"]')).toHaveText(
      /All orders/,
    );
    await expect(nav.getByRole('link', { name: 'All orders' })).toHaveAttribute(
      'href',
      '/account/orders',
    );
    await checkWidths('order-detail');
    await expect(
      page.getByRole('button', { name: 'Pay now', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('row', { name: /Historical shirt/ }),
    ).toBeVisible();

    await page.goto(history);
    await filter('processing');
    await expect(card(fixture.review.orderNumber)).toContainText(
      'Payment confirmation under review',
    );
    await expect(card(fixture.processing.orderNumber)).toContainText(
      'Payment processing',
    );
    await card(fixture.preparing.orderNumber)
      .getByRole('link', { name: /View order/i })
      .click();
    await expect(page.locator('[data-order-status]')).toHaveText(
      'Preparing your order',
    );
    await expect(
      page.getByText(
        'Tracking number will appear after your order is shipped.',
      ),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: /Pay now|Retry payment/i }),
    ).toHaveCount(0);

    await page.goto(history);
    await filter('shipped');
    await expect(cards).toHaveCount(1);
    await card(fixture.shipped.orderNumber)
      .getByRole('link', { name: /View order/i })
      .click();
    await expect(page.locator('[data-order-status]')).toHaveText('Shipped');
    await expect(
      page.getByRole('heading', { name: 'Shipping selected at checkout' }),
    ).toBeVisible();
    await expect(page.locator('[data-quoted-courier]')).toHaveText(
      'J&T Express',
    );
    await expect(
      page.getByRole('region', { name: 'Actual shipment' }),
    ).toContainText('JNE');
    await expect(page.locator('[data-tracking-number]')).toHaveText(
      '000JNE123',
    );
    await expect(page.getByText(/18,765|actual shipping cost/i)).toHaveCount(0);

    await page.goto(history);
    await filter('delivered');
    await card(fixture.delivered.orderNumber)
      .getByRole('link', { name: /View order/i })
      .click();
    await expect(page.locator('[data-order-status]')).toHaveText('Delivered');
    await expect(page.locator('[data-order-timeline] time')).toHaveCount(4);
    await page.goto(
      historyBase + '/id/akun/pesanan/' + fixture.delivered.orderNumber,
    );
    await expect(page.locator('[data-order-status]')).toHaveText('Terkirim');
    const idNav = page.getByRole('navigation', { name: 'Navigasi akun' });
    await expect(idNav.locator('[aria-current="location"]')).toHaveText(
      /Semua pesanan/,
    );
    await expect(
      idNav.getByRole('link', { name: 'Lanjut belanja' }),
    ).toHaveAttribute('href', '/id/koleksi');
    await expect(page.getByText('Nomor resi', { exact: true })).toBeVisible();
    await expect(page.getByText('Rp18.765', { exact: true })).toHaveCount(0);
    await idNav.getByRole('link', { name: 'Lanjut belanja' }).click();
    await expect(page).toHaveURL(historyBase + '/id/koleksi');

    await page.goto(history);
    await filter('cancelled');
    await expect(
      card(fixture.cancelled.orderNumber).locator('[data-order-status]'),
    ).toHaveText('Cancelled');
    expect((await page.goto(foreign))?.status()).toBe(404);
    await expect(
      page.getByText(fixture.foreign.orderNumber, { exact: true }),
    ).toHaveCount(0);
    expect(await fixture.accountingRows()).toEqual(before);
    expect(failedResponses).toEqual([foreign]);
    expect(errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});
