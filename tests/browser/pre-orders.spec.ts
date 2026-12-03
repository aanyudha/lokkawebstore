import { expect, test } from '@playwright/test';
import { buildApp } from '../../src/app.js';
import { readEnv } from '../../src/config/env.js';
import { storefrontNavigationFixture } from '../helpers/storefront-navigation-fixture.js';

test('staff records deposit and final payment, prints both documents and completes a custom pre-order', async ({
  page,
}) => {
  const f = await storefrontNavigationFixture();
  const origin = 'http://127.0.0.1:3072';
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (
      response.status() >= 400 &&
      ['image', 'stylesheet', 'script'].includes(
        response.request().resourceType(),
      )
    )
      errors.push(response.url());
  });
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  try {
    app = await buildApp(
      readEnv({
        ...process.env,
        DATABASE_URL: f.url,
        APP_URL: origin,
        NODE_ENV: 'test',
      }),
      {
        database: { ...f.database, close: async () => {} },
        logger: false,
      },
    );
    await app.listen({ host: '127.0.0.1', port: 3072 });
    await page.goto(origin + '/admin/login');
    await page.getByLabel('Email', { exact: true }).fill(f.admin.email);
    await page
      .getByLabel('Password', { exact: true })
      .fill('temporary-accounting-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page
      .getByRole('navigation', { name: 'Admin' })
      .getByRole('link', { name: 'Pre-Orders', exact: true })
      .click();
    await expect(page.getByText('No pre-orders found.')).toBeVisible();
    await page
      .getByRole('link', { name: 'New pre-order', exact: true })
      .click();
    await page
      .getByRole('searchbox', { name: 'Find a registered customer' })
      .fill(f.customer.customer.email);
    await page.getByRole('button', { name: 'Find customer' }).click();
    await expect(page.getByLabel('Customer', { exact: true })).toHaveValue(
      f.customer.customer.id,
    );
    await page.getByLabel('Required deposit (Rp)').fill('1500000');
    await page.getByLabel('Internal notes').fill('Private fitting detail');
    await page.getByRole('button', { name: 'Add item' }).click();
    const items = page.getByRole('group', { name: 'Custom item' });
    await expect(items).toHaveCount(2);
    for (const [index, item] of [
      { description: 'Custom Batik Blazer', price: '3500000', cost: '1500000' },
      { description: 'Handmade sash', price: '500000', cost: '100000' },
    ].entries()) {
      const group = items.nth(index);
      await group.getByLabel('Description').fill(item.description);
      await group.getByLabel('Unit price (Rp)').fill(item.price);
      await group.getByLabel('Historical unit cost (Rp)').fill(item.cost);
    }
    await page.getByRole('button', { name: 'Create draft' }).click();
    await expect(page).toHaveURL(/\/admin\/pre-orders\/PO-\d{8}-\d{6,}$/);
    const detail = page.url();
    const number = new URL(detail).pathname.split('/').at(-1)!;
    const status = page.locator('[data-po-status]');
    await expect(status).toHaveText('Draft');
    await page.getByRole('button', { name: 'Request deposit' }).click();
    await expect(status).toHaveText('Awaiting DP');
    await expect(page.getByLabel('Amount (Rp)')).toHaveValue('1500000');
    await page.getByRole('button', { name: 'Record DP', exact: true }).click();
    await expect(status).toHaveText('DP paid');
    const receiptHref = (await page
      .getByRole('link', { name: /DP receipt RCP-PO/ })
      .getAttribute('href'))!;
    const receiptResponse = await page.goto(origin + receiptHref);
    expect(receiptResponse?.headers()['cache-control']).toContain(
      'private, no-store',
    );
    await expect(
      page.getByText('Deposit received', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Rp2.500.000', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Print', exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Private fitting detail')).toHaveCount(0);
    await page.emulateMedia({ media: 'print' });
    await expect(
      page.getByRole('button', { name: 'Print', exact: true }),
    ).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await page.goto(detail);
    await page.getByRole('button', { name: 'Start production' }).click();
    await expect(status).toHaveText('In production');
    await page
      .getByLabel('Payment instructions')
      .fill('Use the confirmed LOKKA transfer instructions.');
    await page.getByRole('button', { name: 'Issue final invoice' }).click();
    await expect(status).toHaveText('Final invoice issued');
    await page.getByRole('link', { name: /Final invoice INV-PO/ }).click();
    const invoice = page.url();
    await expect(page.getByText('Rp2.500.000', { exact: true })).toBeVisible();
    await expect(
      page.getByText('Custom Batik Blazer', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Private fitting detail')).toHaveCount(0);
    await page.goto(detail);
    await expect(page.getByLabel('Amount (Rp)')).toHaveValue('2500000');
    await page.getByRole('button', { name: 'Record final payment' }).click();
    await expect(status).toHaveText('Fully paid');
    await expect(page.locator('[data-po-balance]')).toHaveText('Rp0');
    await page.getByRole('button', { name: 'Mark completed' }).click();
    await expect(status).toHaveText('Completed');
    await page.goto(invoice);
    await expect(page.getByText('Rp2.500.000', { exact: true })).toBeVisible();
    await page.goto(origin + '/admin/customers/' + f.customer.customer.id);
    await expect(
      page.getByRole('region', { name: 'Customer pre-orders' }),
    ).toContainText(number);
    await expect(
      page.getByRole('region', { name: 'Customer summary' }),
    ).toContainText('Rp0');
    await page.goto(origin + '/admin/finance/accounting?period=month');
    await expect(page.locator('[data-accounting-revenue]')).toHaveText(
      'Rp4.000.000',
    );
    await expect(page.locator('[data-accounting-cogs]')).toHaveText(
      'Rp1.600.000',
    );
    await page.goto(origin + '/admin/finance/cash-flow?period=month');
    await expect(
      page.locator('[data-transaction-source="PRE_ORDER"]'),
    ).toHaveCount(2);
    expect(errors).toEqual([]);
  } finally {
    try {
      await app?.close();
    } finally {
      await f.cleanup();
    }
  }
});
