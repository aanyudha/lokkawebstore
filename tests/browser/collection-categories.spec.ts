import { test, expect } from '@playwright/test';
import { buildApp } from '../../src/app.js';
import { readEnv } from '../../src/config/env.js';
import { categories, vendors } from '../../src/db/schema/index.js';
import { createCatalog } from '../../src/modules/catalog/service.js';
import { LocalCatalogImageStorage } from '../../src/modules/catalog/storage.js';
import { commercialDatabase } from '../helpers/commercial-database.js';

test('collection categories use localized links and scroll within the navigation', async ({
  page,
}, testInfo) => {
  const fixture = await commercialDatabase();
  const url = 'http://127.0.0.1:3063';
  const env = readEnv({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: fixture.url,
    APP_URL: url,
    HOST: '127.0.0.1',
    PORT: '3063',
  });
  const catalog = createCatalog(
    fixture.database.db,
    new LocalCatalogImageStorage(env.catalogStorageRoot),
  );
  const app = await buildApp(env, {
    database: { ...fixture.database, close: async () => {} },
    logger: false,
  });
  const nav = page.getByRole('navigation', { name: 'Product categories' });
  const top = nav.getByRole('link', { name: 'TOP', exact: true });
  const all = nav.getByRole('link', { name: 'All', exact: true });
  const grid = page.locator('.product-grid');
  const arunika = grid.getByRole('link', { name: 'Arunika', exact: true });
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  try {
    await fixture.database.db
      .insert(vendors)
      .values({ name: 'LOKKA', slug: 'lokka', status: 'active' });
    const category = await catalog.saveCategory({
      name: 'TOP',
      slug: 'top',
      status: 'active',
      sortOrder: '0',
      shortDescription: 'Tops from the LOKKA collection.',
    });
    const productForm = {
      name: 'Arunika',
      slug: 'arunika',
      categoryId: category.id,
      status: 'draft',
    };
    const product = await catalog.saveProduct(productForm);
    await catalog.saveVariant(product.id, {
      name: 'All Size',
      sku: 'ARUNIKA-001',
      price: '850000',
      weightGrams: '300',
      stockQuantity: '5',
      status: 'active',
    });
    await catalog.saveProduct({ ...productForm, status: 'active' }, product.id);
    await app.listen({ host: env.host, port: env.port });

    await page.goto(url + '/collections');
    await expect(nav.getByRole('link')).toHaveText(['All', 'TOP']);
    await expect(all).toHaveAttribute('aria-current', 'page');
    await expect(arunika).toBeVisible();
    const collectionCount = await page.locator('.catalog-count').innerText();
    await top.click();
    await expect(page).toHaveURL(url + '/category/top');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('TOP');
    await expect(page.locator('.page-intro .eyebrow')).toHaveText(
      'LOKKA / TOP',
    );
    await expect(page.locator('.page-intro')).toContainText(
      'Tops from the LOKKA collection.',
    );
    await expect(page.locator('.catalog-count')).toHaveText(collectionCount);
    await expect(top).toHaveAttribute('aria-current', 'page');
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(arunika).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      url + '/category/top',
    );
    const localized = page.getByRole('navigation', { name: 'Kategori produk' });
    await page.goto(url + '/id/koleksi');
    await expect(localized.getByRole('link')).toHaveText(['Semua', 'TOP']);
    await localized.getByRole('link', { name: 'TOP', exact: true }).click();
    await expect(page).toHaveURL(url + '/id/kategori/top');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('TOP');
    await expect(arunika).toBeVisible();

    await catalog.saveCategoryTranslation(category.id, 'id', {
      name: 'ATASAN',
      slug: 'atasan',
    });
    await page.goto(url + '/category/top');
    await expect(
      page.locator('link[rel="alternate"][hreflang="id-ID"]'),
    ).toHaveAttribute('href', url + '/id/kategori/atasan');
    await page
      .locator('.lang-switcher')
      .getByRole('link', { name: 'ID', exact: true })
      .click();
    await expect(page).toHaveURL(url + '/id/kategori/atasan');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('ATASAN');
    await expect(
      localized.getByRole('link', { name: 'ATASAN' }),
    ).toHaveAttribute('aria-current', 'page');
    const semua = localized.getByRole('link', { name: 'Semua' });
    await semua.click();
    await expect(page).toHaveURL(url + '/id/koleksi');
    await expect(semua).toHaveAttribute('aria-current', 'page');
    await localized.getByRole('link', { name: 'ATASAN' }).click();
    await expect(page).toHaveURL(url + '/id/kategori/atasan');
    await expect(
      page.locator('.main-nav').getByRole('link', { name: 'ATASAN' }),
    ).toHaveAttribute('href', '/id/kategori/atasan');

    await page.goto(url + '/category/top');
    await all.click();
    await expect(page).toHaveURL(url + '/collections');
    await arunika.click();
    await expect(page).toHaveURL(url + '/product/arunika');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Arunika');

    for (const [name, slug, sortOrder, status, parentId] of [
      ['Sets', 'sets', '1', 'active', ''],
      ['Dresses', 'dresses', '2', 'active', ''],
      ['Outerwear', 'outerwear', '2', 'active', ''],
      ['Trousers', 'trousers', '3', 'active', ''],
      ['Occasionwear', 'occasionwear', '4', 'active', ''],
      ['Hidden category', 'hidden-category', '0', 'hidden', ''],
      ['Nested category', 'nested-category', '0', 'active', category.id],
    ] as const) {
      await catalog.saveCategory({
        name,
        slug,
        status,
        sortOrder,
        parentId,
      });
    }
    await fixture.database.db.insert(categories).values({
      name: 'Untranslated category',
      slug: 'untranslated-category',
      status: 'active',
    });

    const expected = [
      'All',
      'TOP',
      'Sets',
      'Dresses',
      'Outerwear',
      'Trousers',
      'Occasionwear',
    ];
    await page.goto(url + '/category/sets');
    await expect(nav.getByRole('link', { name: 'Sets' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.locator('.empty-state')).toBeVisible();
    await page.goto(url + '/category/nested-category');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Nested category',
    );
    await expect(nav.locator('[aria-current]')).toHaveCount(0);

    for (const [width, height] of [
      [320, 700],
      [360, 800],
      [390, 844],
      [430, 932],
      [1024, 768],
      [1440, 900],
      [1920, 1080],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(url + '/collections');
      await expect(nav.getByRole('link')).toHaveText(expected);
      expect(await page.locator('.main-nav a').allTextContents()).toEqual(
        expected.slice(1),
      );
      await expect(all).toBeInViewport();
      await expect(top).toBeInViewport();
      await expect(arunika).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
      if (width <= 430) {
        expect(
          await nav.evaluate(
            (element) => element.scrollWidth > element.clientWidth,
          ),
        ).toBe(true);
      }
      await page.screenshot({
        path: testInfo.outputPath(
          `collection-categories-${width}x${height}.png`,
        ),
        fullPage: true,
      });
    }

    await page.setViewportSize({ width: 320, height: 700 });
    await all.focus();
    await page.keyboard.press('Tab');
    await expect(top).toBeFocused();
    await expect(top).toHaveCSS('outline-style', 'solid');
    for (const name of expected.slice(2)) {
      await page.keyboard.press('Tab');
      await expect(nav.getByRole('link', { name, exact: true })).toBeFocused();
    }
    await expect(
      nav.getByRole('link', { name: 'Occasionwear' }),
    ).toBeInViewport();
    expect(await nav.evaluate((element) => element.scrollLeft)).toBeGreaterThan(
      0,
    );
    expect(await page.evaluate(() => window.scrollX)).toBe(0);
    await page.keyboard.press('Tab');
    await expect(arunika).toBeFocused();
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await expect(page.locator('#mobile-drawer nav > a')).toHaveText(
      expected.slice(1),
    );
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
    await fixture.cleanup();
  }
});
