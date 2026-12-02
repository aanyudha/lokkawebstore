import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { buildApp } from '../../src/app.js';
import { readEnv } from '../../src/config/env.js';
import {
  customerEmailChallenges,
  customers,
  customerSessions,
  financialTransactions,
  inventoryMovements,
  orders,
  productVariants,
  sales,
} from '../../src/db/schema/index.js';
import { createCartService } from '../../src/modules/cart/service.js';
import { formatIdr } from '../../src/modules/catalog/validation.js';
import {
  configureCheckoutShipping,
  saveCheckoutAddress,
} from '../helpers/checkout-fixture.js';
import {
  FakeEmailProvider,
  submitBrowserCode,
} from '../helpers/customer-email-fixture.js';
import { storefrontNavigationFixture } from '../helpers/storefront-navigation-fixture.js';

test('Back Office follows registration, verified email and exact paid purchase history', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const f = await storefrontNavigationFixture();
  const staff = await browser.newPage();
  const mail = new FakeEmailProvider();
  const origin = 'http://127.0.0.1:3067';
  const email = 'customer-history@example.test';
  const name = 'Customer History Fixture';
  const password = 'temporary-customer-history-password';
  const list = origin + '/admin/customers';
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  const errors: string[] = [];
  for (const tab of [page, staff]) {
    tab.on('pageerror', (error) => errors.push(error.message));
    tab.on('response', (response) => {
      if (
        response.status() >= 400 &&
        ['script', 'stylesheet', 'image'].includes(
          response.request().resourceType(),
        )
      )
        errors.push(response.url());
    });
  }
  try {
    const method = await configureCheckoutShipping(f.db, f.catalog);
    app = await buildApp(
      readEnv({
        ...process.env,
        DATABASE_URL: f.url,
        APP_URL: origin,
        NODE_ENV: 'test',
        PAYMENT_PROVIDER: 'local',
      }),
      {
        database: { ...f.database, close: async () => {} },
        logger: false,
        emailProvider: mail,
      },
    );
    await app.listen({ host: '127.0.0.1', port: 3067 });

    await page.goto(origin + '/account/register');
    await page.getByLabel('Full name', { exact: true }).fill(name);
    await page.getByLabel('Email address', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password', { exact: true }).fill(password);
    await page
      .getByRole('button', { name: 'Create account', exact: true })
      .click();
    await expect(page).toHaveURL(origin + '/account/verify-email');
    const [customer] = await f.db
      .select()
      .from(customers)
      .where(eq(customers.emailNormalized, email));
    const [challenge] = await f.db
      .select()
      .from(customerEmailChallenges)
      .where(eq(customerEmailChallenges.customerId, customer!.id));
    const detail = list + '/' + customer!.id;

    await staff.goto(origin + '/admin/login');
    await staff.getByLabel('Email', { exact: true }).fill(f.admin.email);
    await staff
      .getByLabel('Password', { exact: true })
      .fill('temporary-accounting-password');
    await staff.getByRole('button', { name: 'Sign in', exact: true }).click();
    await staff
      .getByRole('navigation', { name: 'Admin' })
      .getByRole('link', { name: 'Customers', exact: true })
      .click();
    await expect(staff).toHaveURL(list);
    const row = staff.getByRole('row').filter({ hasText: email });
    await expect(row).toContainText('Unverified');
    await expect(row.getByRole('cell', { name: '0', exact: true })).toHaveCount(
      2,
    );
    await expect(
      row.getByRole('cell', { name: 'Rp0', exact: true }),
    ).toBeVisible();
    await row.getByRole('link', { name: `View ${name}` }).click();
    await expect(staff).toHaveURL(detail);
    await expect(
      staff.getByText('This customer has not placed any webstore orders yet.'),
    ).toBeVisible();
    const markup = await staff.content();
    for (const secret of [
      challenge!.codeHash,
      challenge!.flowTokenHash,
      customer!.passwordHash,
      'code_hash',
      'flow_token_hash',
    ])
      expect(markup).not.toContain(secret);

    await submitBrowserCode(page, mail);
    await expect(page).toHaveURL(origin + '/account');
    const [session] = await f.db
      .select()
      .from(customerSessions)
      .where(eq(customerSessions.customerId, customer!.id));
    const address = await saveCheckoutAddress(f.db, customer!.id);
    await staff.reload();
    await expect(
      staff.getByRole('region', { name: 'Customer profile' }),
    ).toContainText('Verified');
    expect(await staff.content()).not.toContain(session!.tokenHash);
    expect(await staff.content()).not.toContain(session!.csrfTokenHash);

    const place = async (quantity: number) => {
      await createCartService(f.db).mutate(
        customer!.id,
        'add',
        f.variant.id,
        quantity,
      );
      await page.goto(origin + '/cart/review');
      await page
        .getByRole('combobox', { name: 'Select shipping address', exact: true })
        .selectOption(address.id);
      await page
        .getByRole('combobox', { name: 'Shipping method', exact: true })
        .selectOption(method.id);
      await page
        .getByRole('button', { name: 'Review order', exact: true })
        .click();
      await page
        .getByRole('button', { name: 'Place order', exact: true })
        .click();
      await expect(page).toHaveURL(/\/account\/orders\/WEB-\d{8}-\d{6,}$/);
      const orderNumber = new URL(page.url()).pathname.split('/').at(-1)!;
      const [order] = await f.db
        .select()
        .from(orders)
        .where(eq(orders.orderNumber, orderNumber));
      return order!;
    };
    const verifyList = async (orders: number, paid: number, spend: bigint) => {
      await staff.goto(
        list + '?status=has-orders&q=' + encodeURIComponent(email),
      );
      await expect(row.getByRole('cell').nth(4)).toHaveText(String(orders));
      await expect(row.getByRole('cell').nth(5)).toHaveText(String(paid));
      await expect(row.getByRole('cell').nth(6)).toHaveText(formatIdr(spend));
    };
    const pay = async () => {
      await page.getByRole('button', { name: 'Pay now', exact: true }).click();
      await page
        .getByRole('button', { name: 'Simulate success', exact: true })
        .click();
      await expect(page.locator('[data-payment-status]')).toHaveText(
        'Payment confirmed',
      );
    };
    const first = await place(1);
    await verifyList(1, 0, 0n);
    await pay();
    await verifyList(1, 1, first.grandTotal);
    const second = await place(2);
    await pay();
    const total = first.grandTotal + second.grandTotal;
    await verifyList(2, 2, total);
    const third = await place(1);
    await page
      .getByRole('button', { name: 'Cancel order', exact: true })
      .click();
    await expect(page.locator('[data-order-status]')).toHaveText('Cancelled');

    const accountingState = async () =>
      Promise.all([
        f.db.select().from(sales).orderBy(sales.id),
        f.db
          .select()
          .from(financialTransactions)
          .orderBy(financialTransactions.id),
        f.db.select().from(inventoryMovements).orderBy(inventoryMovements.id),
        f.db.select().from(productVariants).orderBy(productVariants.id),
      ]);
    const before = await accountingState();
    await verifyList(3, 2, total);
    await row.getByRole('link', { name: `View ${name}` }).click();
    const history = staff.getByRole('region', {
      name: 'Webstore purchase history',
    });
    await expect(
      history.getByRole('row').filter({ hasText: third.orderNumber }),
    ).toContainText('Cancelled');
    await expect(
      history.getByRole('row').filter({ hasText: first.orderNumber }),
    ).toContainText('Confirmed');
    await expect(
      staff.getByRole('region', { name: 'Customer summary' }),
    ).toContainText(formatIdr(total));
    await staff.setViewportSize({ width: 390, height: 844 });
    expect(
      await staff.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    const link = history.getByRole('link', {
      name: `View order ${second.orderNumber}`,
    });
    await expect(link).toHaveAttribute(
      'href',
      `/admin/orders/${second.orderNumber}`,
    );
    await link.click();
    await expect(staff).toHaveURL(
      origin + '/admin/orders/' + second.orderNumber,
    );
    await expect(
      staff.getByRole('heading', { name: 'Order summary' }),
    ).toBeVisible();
    expect(await accountingState()).toEqual(before);
    expect(errors).toEqual([]);
  } finally {
    await staff.close();
    try {
      await app?.close();
    } finally {
      await f.cleanup();
    }
  }
});
