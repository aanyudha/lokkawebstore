import { test, expect } from '@playwright/test';
import sharp from 'sharp';
import { buildApp } from '../../src/app.js';
import { readEnv } from '../../src/config/env.js';
import { products } from '../../src/db/schema/index.js';
import { createCatalog } from '../../src/modules/catalog/service.js';
import { LocalCatalogImageStorage } from '../../src/modules/catalog/storage.js';
import type { ProductTranslationGenerator } from '../../src/modules/catalog/product-translation-generator.js';
import { investorFixture } from '../helpers/investor-fixture.js';

test('reviews both translation directions, protects existing content and saves atomically', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const fixture = await investorFixture();
  const url = 'http://127.0.0.1:3064';
  const env = readEnv({
    ...process.env,
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '3064',
    APP_URL: url,
    DATABASE_URL: fixture.url,
    CATALOG_STORAGE_ROOT: 'storage/browser/product-content-translation',
  });
  const storage = new LocalCatalogImageStorage(env.catalogStorageRoot);
  const catalog = createCatalog(fixture.db, storage);
  let calls = 0;
  let fail = false;
  let imageKeys: string[] = [];
  const generator: ProductTranslationGenerator = {
    async translateProductContent(source, input) {
      calls++;
      if (fail) throw new Error('Provider failure with internal details');
      if (source === 'en')
        return {
          ...input,
          name: 'An invented name',
          description: 'Atasan dengan bahan katun yang ringan.',
        };
      return {
        ...input,
        name: calls === 1 ? 'Salaba Batik Top' : 'Salaba Top Revised',
        description: 'A lightweight cotton top made with printed batik.',
      };
    },
  };
  const app = await buildApp(env, {
    database: { ...fixture.database, close: async () => {} },
    logger: false,
    productTranslationGenerator: generator,
  });
  const details = page.getByRole('form', {
    name: 'Product Details',
    exact: true,
  });
  const input = (name: string) => details.getByLabel(name, { exact: true });
  const save = details.getByRole('button', { name: 'Save product details' });
  const section = details.locator('[data-content-version]');
  const warning = page.getByRole('dialog', { name: 'Regenerate translation?' });
  const gen = '/admin/products/translation-draft';
  try {
    await app.listen({ host: env.host, port: env.port });
    expect(
      (
        await page.request.post(url + gen, { maxRedirects: 0, data: {} })
      ).status(),
    ).toBe(303);
    await page.goto(url + '/admin/login');
    await page.getByLabel('Email', { exact: true }).fill(fixture.admin.email);
    await page
      .getByLabel('Password', { exact: true })
      .fill('temporary-investor-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.goto(url + '/admin/products/new');
    const csrf = await details.locator('[name="csrf"]').inputValue();
    const manualOnly = await buildApp(
      { ...env, deepLApiKey: undefined },
      {
        database: { ...fixture.database, close: async () => {} },
        logger: false,
      },
    );
    try {
      const cookie = (await page.context().cookies())
        .map(({ name, value }) => `${name}=${value}`)
        .join('; ');
      const unavailable = await manualOnly.inject({
        method: 'POST',
        url: gen,
        headers: { cookie },
        payload: { csrf, name: 'Arunika', sourceLanguage: 'en' },
      });
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.json().message).toContain(
        'edit the other version manually',
      );
    } finally {
      await manualOnly.close();
    }
    expect(
      (await page.request.post(url + gen, { data: { name: 'Test' } })).status(),
    ).toBe(403);
    expect(
      (
        await page.request.post(url + gen, {
          headers: { Origin: 'https://untrusted.example' },
          data: { csrf, name: 'Test' },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.post(url + gen, { data: { csrf, name: 'Arunika' } })
      ).status(),
    ).toBe(422);
    expect(calls).toBe(0);

    const existingProducts = await fixture.db.select().from(products);
    const name = 'Atasan Batik Salaba';
    await input('Name').fill(name);
    await input('Slug').fill('salaba');
    await input('Full description').fill(
      'Atasan dengan bahan katun yang ringan, dibuat dari batik cetak.',
    );
    await expect(details.getByText('Detected: Bahasa Indonesia')).toBeVisible();
    await expect(section).not.toHaveAttribute('open', '');
    await details
      .getByRole('button', { name: 'Generate English', exact: true })
      .click();
    await expect(input('Translated slug')).toHaveValue('salaba-batik-top');
    await expect(input('Translated name')).toHaveValue('Salaba Batik Top');
    await expect(section).toHaveAttribute('open', '');
    await expect(details.getByText('Unsaved changes')).toBeVisible();
    expect(await fixture.db.select().from(products)).toHaveLength(
      existingProducts.length,
    );
    await input('Translated short description').fill(
      'Owner reviewed description',
    );

    for (const [width, height] of [
      [390, 844],
      [768, 1024],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
      await expect(input('Translated name')).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`product-translation-${width}x${height}.png`),
        fullPage: true,
      });
    }
    await save.click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Product details saved.' }),
    ).toBeVisible();
    const editUrl = new URL(page.url());
    const productId = editUrl.pathname.split('/')[3]!;
    expect((await catalog.product(productId)).name).toBe(name);
    expect(await catalog.productTranslationFor(productId, 'en')).toMatchObject({
      slug: 'salaba-batik-top',
      shortDescription: 'Owner reviewed description',
    });
    expect(await catalog.productTranslationFor(productId, 'id')).toMatchObject({
      name,
      slug: 'salaba',
    });
    await expect(section).not.toHaveAttribute('open', '');

    await catalog.saveVariant(productId, {
      name: 'All Size',
      sku: 'SALABA-TEST',
      price: '850000',
      weightGrams: '200',
      stockQuantity: '2',
      status: 'active',
    });
    const image = await sharp({
      create: { width: 40, height: 60, channels: 3, background: '#e7dfd0' },
    })
      .png()
      .toBuffer();
    await catalog.addImages(productId, [image], 'Salaba');
    const before = await catalog.relations([productId]);
    imageKeys = before.images.map(({ storageKey }) => storageKey);
    const source = await catalog.product(productId);
    await catalog.saveProduct(
      {
        name: source.name,
        slug: source.slug,
        description: source.description ?? '',
        status: 'active',
      },
      productId,
    );
    await catalog.saveProduct({
      name: 'Reserved',
      slug: 'reserved-translation',
      status: 'draft',
    });
    await page.goto(url + editUrl.pathname);
    await details.getByRole('button', { name: 'Regenerate English' }).click();
    await expect(warning).toBeVisible();
    await warning.getByRole('button', { name: 'Cancel' }).click();
    expect(calls).toBe(1);
    await section.locator('summary').click();
    await expect(input('Translated short description')).toHaveValue(
      'Owner reviewed description',
    );
    fail = true;
    await details.getByRole('button', { name: 'Regenerate English' }).click();
    await warning
      .getByRole('button', { name: 'Regenerate', exact: true })
      .click();
    await expect(
      details.getByText(
        'Translation could not be generated. Your product content has not been changed.',
      ),
    ).toBeVisible();
    await expect(input('Name')).toHaveValue(name);
    await expect(input('Translated name')).toHaveValue('Salaba Batik Top');
    fail = false;
    await details.getByRole('button', { name: 'Regenerate English' }).click();
    await warning
      .getByRole('button', { name: 'Regenerate', exact: true })
      .click();
    await expect(input('Translated name')).toHaveValue('Salaba Top Revised');
    await expect(input('Translated slug')).toHaveValue('salaba-batik-top');
    expect((await catalog.productTranslationFor(productId, 'en'))?.name).toBe(
      'Salaba Batik Top',
    );
    await input('Translated slug').fill('reserved-translation');
    await input('SEO Title').fill('Owner reviewed SEO title');
    await expect(
      details.getByText(
        'Saving this slug change will change an existing public product URL.',
      ),
    ).toBeVisible();
    await save.click();
    await expect(input('Translated slug')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(input('Translated name')).toHaveValue('Salaba Top Revised');
    expect((await catalog.productTranslationFor(productId, 'en'))?.slug).toBe(
      'salaba-batik-top',
    );
    expect((await catalog.product(productId)).seoTitle).toBeNull();
    await input('Translated slug').fill('salaba-batik-top');
    await save.click();
    await expect(section).not.toHaveAttribute('open', '');
    expect(await catalog.relations([productId])).toEqual(before);
    expect((await catalog.product(productId)).name).toBe(name);
    expect((await catalog.product(productId)).seoTitle).toBe(
      'Owner reviewed SEO title',
    );

    await page.goto(url + '/product/salaba-batik-top');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Salaba Top Revised',
    );
    await page
      .locator('.lang-switcher')
      .getByRole('link', { name: 'ID', exact: true })
      .click();
    await expect(page).toHaveURL(url + '/id/produk/salaba');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);

    await page.goto(url + '/admin/products/new');
    await input('Name').fill('Arunika');
    await expect(
      details.getByRole('button', { name: 'Generate other language' }),
    ).toBeDisabled();
    await input('Source language').selectOption('en');
    await input('Full description').fill('A relaxed top made with cotton.');
    await details.getByRole('button', { name: 'Generate Indonesian' }).click();
    await expect(input('Translated name')).toHaveValue('Arunika');
    await expect(input('Translated slug')).toHaveValue('arunika');
    await expect(input('Translated full description')).toHaveValue(
      'Atasan dengan bahan katun yang ringan.',
    );
    await save.click();
    await expect(section).not.toHaveAttribute('open', '');
    const reverseId = new URL(page.url()).pathname.split('/')[3]!;
    expect(await catalog.productTranslationFor(reverseId, 'id')).toMatchObject({
      name: 'Arunika',
      slug: 'arunika',
    });
    expect((await catalog.product(reverseId)).description).toBe(
      'A relaxed top made with cotton.',
    );
    const generations = calls;
    await section.locator('summary').click();
    await input('Translated SEO description').fill(
      'Deskripsi yang ditinjau oleh staf.',
    );
    await save.click();
    await expect(section).not.toHaveAttribute('open', '');
    expect(calls).toBe(generations);
    expect(
      (await catalog.productTranslationFor(reverseId, 'id'))?.seoDescription,
    ).toBe('Deskripsi yang ditinjau oleh staf.');

    await section.locator('summary').click();
    await input('Translated SEO description').fill('Draf dari tab lama');
    await catalog.saveProductTranslation(reverseId, 'id', {
      name: 'Arunika',
      slug: 'arunika',
      seoDescription: 'Perubahan dari tab lain.',
    });
    await save.click();
    await expect(page.locator('#form-error')).toContainText(
      'A saved translation changed',
    );
    await expect(input('Translated SEO description')).toHaveValue(
      'Draf dari tab lama',
    );
    expect(
      (await catalog.productTranslationFor(reverseId, 'id'))?.seoDescription,
    ).toBe('Perubahan dari tab lain.');
  } finally {
    await app.close();
    await Promise.all(imageKeys.map((key) => storage.remove(key)));
    await fixture.cleanup();
  }
});
