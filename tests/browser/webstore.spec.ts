import {
  FakeEmailProvider,
  submitBrowserCode,
} from '../helpers/customer-email-fixture.js';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { storefrontNavigationFixture } from '../helpers/storefront-navigation-fixture.js';
import { buildApp } from '../../src/app.js';
import { readEnv } from '../../src/config/env.js';
import {
  directCosts,
  products,
  productVariants,
  financialTransactions,
  inventoryMovements,
  sales,
} from '../../src/db/schema/index.js';
import { createOrderService } from '../../src/modules/orders/service.js';
import { createCustomerAddresses } from '../../src/modules/customer/addresses.js';
import { createShippingMethods } from '../../src/modules/shipping/methods.js';
import {
  configureCheckoutShipping,
  sampleAddress,
} from '../helpers/checkout-fixture.js';
import { resolvePeriod } from '../../src/modules/finance/ledger.js';

const purchaseViewports = [
  { width: 320, height: 700 },
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
];

async function checkPurchaseLayout(
  page: Page,
  state: string,
  controls: Locator[],
) {
  for (const viewport of purchaseViewports) {
    await page.setViewportSize(viewport);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(viewport.width);
    for (const control of controls) {
      await expect(control).toBeVisible();
      const box = (await control.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    if ([390, 1440].includes(viewport.width)) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: `test-results/purchase-${state}-${viewport.width}.png`,
        fullPage: true,
      });
    }
  }
}

test('cart, delivery selection and review create an immutable unpaid order in EN and ID', async ({
  page,
}) => {
  test.setTimeout(120000);
  page.setDefaultTimeout(15000);
  const f = await storefrontNavigationFixture();
  expect(new URL(f.url).pathname).toMatch(/^\/lokka_verify_/);
  expect(f.url).not.toBe(process.env.LOKKA_BROWSER_DATABASE_SOURCE);
  const base = 'http://127.0.0.1:3052';
  const mail = new FakeEmailProvider();
  const app = await buildApp(
    readEnv({
      ...process.env,
      DATABASE_URL: f.url,
      APP_URL: base,
      NODE_ENV: 'test',
      APP_RUNTIME: 'fastify',
    }),
    {
      database: { ...f.database, close: async () => {} },
      emailProvider: mail,
      logger: false,
    },
  );
  const errors: string[] = [],
    bad: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().endsWith('/favicon.ico'))
      bad.push(`${response.status()} ${response.url()}`);
  });
  try {
    const method = await configureCheckoutShipping(f.db, f.catalog);
    await f.catalog.saveProduct(
      {
        name: 'Demo Shirt',
        slug: 'demo-shirt',
        status: 'active',
        categoryId: f.ready.id,
      },
      f.product.id,
    );
    for (const locale of ['en', 'id'])
      await f.catalog.saveProductTranslation(f.product.id, locale, {
        name: 'Demo Shirt',
        slug: 'demo-shirt',
      });
    const [large] = await f.db
      .insert(productVariants)
      .values({
        productId: f.product.id,
        name: 'L',
        sku: 'SHIRT-L',
        price: 800000n,
        stockQuantity: 5,
        weightGrams: 200,
        status: 'active',
        sortOrder: 1,
      })
      .returning();
    await app.listen({ host: '127.0.0.1', port: 3052 });
    await page.goto(base + '/cart/review');
    await expect(page).toHaveURL(
      base + '/account/login?returnTo=%2Fcart%2Freview',
    );
    await page
      .getByLabel('Email address', { exact: true })
      .fill(f.customer.customer.email);
    await page
      .getByLabel('Password', { exact: true })
      .fill('temporary-customer-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await submitBrowserCode(page, mail);
    await expect(page).toHaveURL(base + '/cart/review');
    await expect(page.locator('.header-actions > .header-account')).toHaveText(
      'Diego',
    );
    await page.goto(`${base}/product/demo-shirt`);
    await expect(page.locator('.gallery .product-placeholder')).toBeVisible();
    await page
      .locator('.variant-picker')
      .getByText('L', { exact: true })
      .click();
    await expect(page.locator('[data-variant-price]')).toHaveText('Rp800,000');
    await expect(page.getByLabel('Quantity', { exact: true })).toHaveAttribute(
      'max',
      '5',
    );
    await page
      .locator('.variant-picker')
      .getByText('M', { exact: true })
      .click();
    await page
      .getByRole('button', { name: 'Add to cart', exact: true })
      .click();
    await expect(page).toHaveURL(base + '/cart');
    await expect(page.locator('[data-cart-count]')).toHaveText('1');
    await expect(page.locator('.main-nav a')).toHaveText([
      'First category',
      'Ready to Wear',
    ]);
    await page.setViewportSize({ width: 320, height: 700 });
    await page.getByRole('spinbutton').fill('3');
    await page.getByRole('button', { name: 'Update', exact: true }).click();
    await expect(page.locator('[data-subtotal]')).toHaveText('Rp2,385,000');
    await expect(page.locator('[data-cart-count]')).toHaveText('3');
    await page.getByRole('spinbutton').fill('2');
    await page.getByRole('button', { name: 'Update', exact: true }).click();
    await expect(page.locator('[data-subtotal]')).toHaveText('Rp1,590,000');
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(
      page.getByRole('link', { name: 'Checkout', exact: true }),
    ).toHaveCount(0);
    const empty = page.getByRole('region', { name: 'Your cart is empty' });
    await expect(empty.getByRole('heading', { level: 2 })).toBeVisible();
    await expect(
      empty.getByText('Add pieces you love to continue.'),
    ).toBeVisible();
    const continueShopping = empty.getByRole('link', {
      name: 'Continue shopping',
    });
    for (const width of [360, 390, 430]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(continueShopping).toBeInViewport({ ratio: 1 });
      const content = (await page.locator('main').boundingBox())!;
      const footer = (await page.locator('.site-footer').boundingBox())!;
      expect(footer.y - content.y - content.height).toBeLessThanOrEqual(32);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
    }
    await expect(
      page.locator('main').getByRole('link', { name: 'Orders', exact: true }),
    ).toHaveCount(0);
    await continueShopping.click();
    await expect(page).toHaveURL(base + '/collections');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/product/demo-shirt`);
    await page
      .getByRole('button', { name: 'Add to cart', exact: true })
      .click();
    const checkout = page.getByRole('link', { name: 'Checkout', exact: true });
    await checkPurchaseLayout(page, 'cart', [
      page.getByRole('spinbutton'),
      page.getByRole('button', { name: 'Update', exact: true }),
      page.getByRole('button', { name: 'Remove', exact: true }),
      checkout,
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileCart = page.getByRole('link', { name: 'Cart 1', exact: true });
    await expect(mobileCart).toHaveAttribute('href', '/cart');
    await expect(mobileCart.locator('[data-cart-count]')).toBeVisible();
    await expect(mobileCart.locator('[data-cart-count]')).toHaveText('1');
    await page
      .locator('main')
      .getByRole('link', { name: 'Continue shopping' })
      .click();
    await expect(page).toHaveURL(base + '/collections');
    await page.goto(base + '/cart');
    await checkout.click();
    await expect(page).toHaveURL(base + '/cart/review');
    const backToCart = page.getByRole('link', { name: 'Back to cart' });
    await backToCart.click();
    await expect(page).toHaveURL(base + '/cart');
    await checkout.click();
    await f.db
      .update(productVariants)
      .set({ weightGrams: 0, updatedAt: new Date() })
      .where(eq(productVariants.id, f.variant.id));
    await page.reload();
    await expect(
      page.getByText('A product is missing its shipping weight.', {
        exact: false,
      }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Place order' })).toHaveCount(
      0,
    );
    await f.db
      .update(productVariants)
      .set({ price: 810000n, weightGrams: 300, updatedAt: new Date() })
      .where(eq(productVariants.id, f.variant.id));
    await page.reload();
    const addAddress = page
      .locator('summary')
      .filter({ hasText: 'Add shipping address' });
    const addForm = page.locator('details').filter({ has: addAddress });
    const saveAddress = addForm.getByRole('button', {
      name: 'Save address',
      exact: true,
    });
    await expect(addForm).toHaveAttribute('open', '');
    await addAddress.focus();
    await page.keyboard.press('Enter');
    await expect(addForm).not.toHaveAttribute('open', '');
    await expect(saveAddress).toBeHidden();
    await addAddress.press('Space');
    await expect(addForm).toHaveAttribute('open', '');
    await expect(saveAddress).toBeVisible();
    await page
      .getByLabel('Label (optional)', { exact: true })
      .fill(sampleAddress.label);
    await page
      .getByLabel('Recipient name', { exact: true })
      .fill(sampleAddress.recipientName);
    await page
      .getByLabel('Phone number', { exact: true })
      .fill(sampleAddress.phone);
    await page
      .getByLabel('Address line 1', { exact: true })
      .fill(sampleAddress.addressLine1);
    await page
      .getByLabel('District or kecamatan', { exact: true })
      .fill(sampleAddress.district);
    await page
      .getByLabel('City or regency', { exact: true })
      .fill(sampleAddress.city);
    await page
      .getByLabel('Province', { exact: true })
      .fill(sampleAddress.province);
    await page
      .getByLabel('Postal code', { exact: true })
      .fill(sampleAddress.postalCode);
    await page.getByLabel('Use as default address', { exact: true }).check();
    await checkPurchaseLayout(page, 'checkout-open', [
      addAddress,
      saveAddress,
      backToCart,
    ]);
    await saveAddress.click();
    const addresses = createCustomerAddresses(f.db);
    const [address] = await addresses.list(f.customer.customer.id);
    expect(address?.isDefault).toBe(true);
    await expect(addForm).not.toHaveAttribute('open', '');
    const reviewOrder = page.getByRole('button', {
      name: 'Review order',
      exact: true,
    });
    const editAddress = page
      .locator('summary')
      .filter({ hasText: 'Edit address' });
    await checkPurchaseLayout(page, 'checkout-closed', [
      addAddress,
      editAddress,
      reviewOrder,
      backToCart,
    ]);
    await editAddress.click();
    const editForm = page.locator('details').filter({ has: editAddress });
    await editForm
      .getByLabel('Label (optional)', { exact: true })
      .fill('Home delivery');
    await editForm
      .getByRole('button', { name: 'Save address', exact: true })
      .click();
    await expect(editAddress).toContainText('Home delivery');
    await page
      .getByRole('combobox', { name: 'Select shipping address', exact: true })
      .selectOption(address!.id);
    await page
      .getByRole('combobox', { name: 'Shipping method', exact: true })
      .selectOption(method.id);
    await reviewOrder.click();
    await expect(page.locator('[data-shipping-address]')).toContainText(
      sampleAddress.addressLine1,
    );
    await expect(page.locator('[data-subtotal]')).toHaveText('Rp810,000');
    await expect(page.locator('[data-shipment-weight]')).toContainText('300 g');
    await expect(page.locator('[data-shipping-amount]')).toHaveText('Rp22,000');
    await expect(page.locator('[data-grand-total]')).toHaveText('Rp832,000');
    const placeOrder = page.getByRole('button', { name: 'Place order' });
    const changeDelivery = page.getByRole('link', {
      name: 'Change address or shipping method',
    });
    await checkPurchaseLayout(page, 'review', [
      placeOrder,
      changeDelivery,
      backToCart,
    ]);
    await changeDelivery.click();
    await expect(reviewOrder).toBeVisible();
    await reviewOrder.click();
    await page.setViewportSize({ width: 390, height: 844 });
    const period = resolvePeriod({
      period: 'custom',
      from: '2000-01-01',
      to: '2100-01-01',
    });
    const accountingBefore = await f.accounting.report(period);
    await page
      .getByRole('button', { name: 'Place order', exact: true })
      .click();
    await expect(page).toHaveURL(/\/account\/orders\/WEB-\d{8}-\d{6,}$/);
    const number = await page.locator('main h1').innerText();
    await expect(page.locator('[data-order-status]')).toHaveText(
      'Waiting for payment',
    );
    await expect(page.locator('[data-subtotal]')).toHaveText('Rp810,000');
    await expect(page.locator('[data-grand-total]')).toHaveText('Rp832,000');
    await expect(page.locator('[data-cart-count]')).toHaveText('0');
    const orderService = createOrderService(f.db);
    const snapshot = await orderService.get(f.customer.customer.id, number);
    expect(snapshot!.items[0]!.costSnapshot).toBe(300000n);
    expect(snapshot!.items[0]!.unitWeightGrams).toBe(300);
    expect(await f.accounting.report(period)).toEqual(accountingBefore);
    expect(
      (
        await f.db
          .select()
          .from(productVariants)
          .where(eq(productVariants.id, f.variant.id))
      )[0]!.stockQuantity,
    ).toBe(100);
    await f.db
      .update(products)
      .set({ name: 'Edited Shirt', updatedAt: new Date() })
      .where(eq(products.id, f.product.id));
    await f.db
      .update(productVariants)
      .set({
        name: 'Edited M',
        sku: 'EDITED-M',
        price: 999000n,
        weightGrams: 450,
        updatedAt: new Date(),
      })
      .where(eq(productVariants.id, f.variant.id));
    await f.db
      .update(directCosts)
      .set({ amountRupiah: 600000n, updatedAt: new Date() })
      .where(eq(directCosts.id, f.cost.id));
    await addresses.save(
      f.customer.customer.id,
      { ...sampleAddress, addressLine1: 'Changed address' },
      address!.id,
    );
    await createShippingMethods(f.db).save(
      { name: 'Changed delivery', amountRupiah: '45000', status: 'inactive' },
      method.id,
    );
    await page.reload();
    await expect(page.locator('tbody')).toContainText('Demo Shirt');
    await expect(page.locator('tbody')).toContainText('ACC-M');
    await expect(page.locator('tbody')).toContainText('Rp810,000');
    await expect(page.locator('[data-shipping-address]')).toContainText(
      sampleAddress.addressLine1,
    );
    await expect(page.locator('[data-shipping-method]')).toContainText(
      'Standard delivery',
    );
    await expect(page.locator('[data-shipment-weight]')).toContainText('300 g');
    expect(await orderService.get(f.customer.customer.id, number)).toEqual(
      snapshot,
    );
    await page.screenshot({
      path: 'test-results/e1-order-history.png',
      fullPage: true,
    });
    await page.getByRole('link', { name: 'All orders', exact: true }).click();
    await page
      .getByRole('link', { name: `View order ${number}`, exact: true })
      .click();
    await page
      .getByRole('button', { name: 'Cancel order', exact: true })
      .click();
    await expect(page.locator('[data-order-status]')).toHaveText('Cancelled');
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page
      .locator('#mobile-drawer')
      .getByRole('link', { name: 'Bahasa Indonesia', exact: true })
      .click();
    await expect(page).toHaveURL(`${base}/id/akun/pesanan/${number}`);
    await expect(page.locator('[data-order-status]')).toHaveText('Dibatalkan');
    await page.locator('.header-cart').click();
    await expect(page.locator('main h1')).toHaveText('Keranjang');
    await expect(
      page.getByRole('heading', { name: 'Keranjang Anda kosong' }),
    ).toBeVisible();
    await expect(page.locator('.cart-empty a')).toHaveAttribute(
      'href',
      '/id/koleksi',
    );
    await page.goto(`${base}/id/produk/demo-shirt`);
    await expect(
      page.getByRole('button', { name: 'Tambah ke keranjang' }),
    ).toBeEnabled();
    await f.db
      .update(productVariants)
      .set({ stockQuantity: 0, updatedAt: new Date() })
      .where(eq(productVariants.productId, f.product.id));
    await page.reload();
    await expect(
      page.getByRole('button', { name: 'Tambah ke keranjang' }),
    ).toBeDisabled();
    expect(await f.db.select().from(sales)).toHaveLength(0);
    expect(await f.db.select().from(financialTransactions)).toHaveLength(0);
    expect(await f.db.select().from(inventoryMovements)).toHaveLength(0);
    expect(snapshot!.subtotal).toBe(810000n);
    expect(large).toBeDefined();
    expect(errors).toEqual([]);
    expect(bad).toEqual([]);
  } finally {
    await app.close();
    await f.cleanup();
  }
});
