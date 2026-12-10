import { expect, test } from '@playwright/test';
import { buildApp } from '../../src/app.js';
import { readEnv } from '../../src/config/env.js';
import { createCatalog } from '../../src/modules/catalog/service.js';
import type { ContentTranslationGenerator } from '../../src/modules/catalog/content-translation-generator.js';
import { investorFixture } from '../helpers/investor-fixture.js';

test('translates categories in both directions and publishes only reviewed content', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const fixture = await investorFixture();
  const url = 'http://127.0.0.1:3065';
  const env = readEnv({
    ...process.env,
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '3065',
    APP_URL: url,
    DATABASE_URL: fixture.url,
  });
  const catalog = createCatalog(fixture.db, fixture.storage);
  let fail = false;
  const calls: { source: string; kind: string; fields: string[] }[] = [];
  const generator: ContentTranslationGenerator = {
    async translateContent(source, content, kind) {
      calls.push({ source, kind, fields: Object.keys(content).sort() });
      if (fail) throw new Error('Fixture provider unavailable');
      return source === 'id'
        ? {
            name: 'Tops',
            shortDescription: 'Lightweight tops from LOKKA.',
            seoTitle: 'Tops by LOKKA',
            seoDescription: 'Browse lightweight LOKKA tops.',
          }
        : {
            name: 'ATASAN',
            shortDescription: 'Koleksi atasan LOKKA.',
            seoTitle: 'Atasan LOKKA',
            seoDescription: 'Temukan koleksi atasan LOKKA.',
          };
    },
  };
  const app = await buildApp(env, {
    database: { ...fixture.database, close: async () => {} },
    logger: false,
    contentTranslationGenerator: generator,
  });
  const form = page.getByRole('form', { name: 'Category details' });
  const input = (name: string) => form.getByLabel(name, { exact: true });
  const save = form.getByRole('button', { name: 'Save category' });
  const draft = form.locator('[data-content-version]');
  const target = (label: string) => draft.getByLabel(new RegExp(`: ${label}$`));
  const confirmation = page.getByRole('dialog', {
    name: 'Regenerate translation?',
  });
  const generateRoute = '/admin/categories/translation-draft';
  const enNav = page.getByRole('navigation', { name: 'Product categories' });
  const idNav = page.getByRole('navigation', { name: 'Kategori produk' });
  const base = '/admin/categories';
  try {
    await app.listen({ host: env.host, port: env.port });
    expect(
      (
        await page.request.post(url + generateRoute, {
          data: {},
          maxRedirects: 0,
        })
      ).status(),
    ).toBe(303);
    await page.goto(url + '/admin/login');
    await page.getByLabel('Email', { exact: true }).fill(fixture.admin.email);
    await page
      .getByLabel('Password', { exact: true })
      .fill('temporary-investor-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.goto(url + base + '/new');
    const csrf = await form.locator('[name="csrf"]').inputValue();
    expect(
      (
        await page.request.post(url + generateRoute, { data: { name: 'TOP' } })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.post(url + generateRoute, {
          headers: { Origin: 'https://untrusted.example' },
          data: { csrf, name: 'TOP', sourceLanguage: 'en' },
        })
      ).status(),
    ).toBe(403);
    expect(calls).toHaveLength(0);

    const before = await catalog.categoryList();
    await input('Name').fill('Atasan Batik');
    await input('Short description').fill(
      'Koleksi atasan LOKKA dengan bahan ringan.',
    );
    await input('Status').selectOption('active');
    await input('Sort order').fill('7');
    await expect(form.getByText('Detected: Bahasa Indonesia')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route(
      `**${generateRoute}`,
      async (route) => {
        await route.fulfill({
          status: 503,
          json: { message: 'Automatic translation is unavailable.' },
        });
      },
      { times: 1 },
    );
    const generateEnglish = form.getByRole('button', {
      name: 'Generate English',
      exact: true,
    });
    await generateEnglish.click();
    const helper = form.getByText(
      'Automatic translation unavailable · Manual editing is still available.',
    );
    await expect(helper).toBeVisible();
    await expect(helper).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    expect((await generateEnglish.boundingBox())!.height).toBeLessThan(
      (await save.boundingBox())!.height,
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: testInfo.outputPath('category-translation-unavailable-390x844.png'),
      fullPage: true,
    });
    await form
      .getByRole('button', { name: 'Generate English', exact: true })
      .click();
    await expect(draft.locator('[data-version-title]')).toHaveText('English');
    await expect(draft.locator('[data-version-state]')).toHaveText('Unsaved');
    await expect(target('Name')).toHaveValue('Tops');
    await expect(target('Slug')).toHaveValue('tops');
    await expect(target('Full description')).toHaveCount(0);
    await expect(form.getByText('Unsaved changes')).toBeVisible();
    expect(await catalog.categoryList()).toEqual(before);
    expect(calls[0]).toEqual({
      source: 'id',
      kind: 'category',
      fields: ['name', 'seoDescription', 'seoTitle', 'shortDescription'],
    });
    const native = page.waitForEvent('dialog').then(async (dialog) => {
      expect(dialog.type()).toBe('beforeunload');
      await dialog.dismiss();
    });
    await page.evaluate(() => setTimeout(() => location.reload(), 0));
    await native;
    await expect(target('Slug')).toHaveValue('tops');
    await target('Short description').fill('Owner reviewed tops.');
    for (const [width, height] of [
      [390, 844],
      [768, 1024],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
      await expect(target('Name')).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: testInfo.outputPath(
          `category-translation-${width}x${height}.png`,
        ),
        fullPage: true,
      });
    }
    await save.click();
    await expect(page).toHaveURL(url + base);
    const created = (await catalog.categoryList()).find(
      (category) => category.slug === 'atasan-batik',
    )!;
    expect(created).toMatchObject({
      parentId: null,
      status: 'active',
      sortOrder: 7,
    });
    expect(
      await catalog.categoryTranslationFor(created.id, 'en'),
    ).toMatchObject({
      name: 'Tops',
      slug: 'tops',
      shortDescription: 'Owner reviewed tops.',
    });
    await page.goto(url + '/category/tops');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tops');
    await expect(page.locator('.page-intro')).toContainText(
      'Owner reviewed tops.',
    );
    await expect(page).toHaveTitle('Tops by LOKKA | LOKKA');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      'content',
      'Browse lightweight LOKKA tops.',
    );

    const top = await catalog.saveCategory({
      name: 'TOP',
      slug: 'top',
      status: 'active',
      sortOrder: '3',
    });
    const parent = await catalog.saveCategory({
      name: 'Parent category',
      slug: 'category-parent-for-translation',
      status: 'hidden',
    });
    await catalog.saveCategory({
      name: 'Reserved',
      slug: 'reserved-category-slug',
      status: 'hidden',
    });
    const savedEn = await catalog.categoryTranslationFor(created.id, 'en');
    const savedId = await catalog.categoryTranslationFor(created.id, 'id');
    const englishCollision = await page.request.post(
      url + base + '/' + created.id,
      {
        form: {
          csrf,
          name: created.name,
          slug: created.slug,
          status: 'active',
          sortOrder: '7',
          contentSource: 'id',
          sourceRevision: savedId!.updatedAt.toISOString(),
          targetRevision: savedEn!.updatedAt.toISOString(),
          'translation-name': 'Tops',
          'translation-slug': 'reserved-category-slug',
        },
      },
    );
    expect(englishCollision.status()).toBe(422);
    expect(await englishCollision.text()).toMatch(
      /id="category-translation-slug"[^>]+aria-invalid="true"/,
    );
    expect(await catalog.categoryTranslationFor(created.id, 'en')).toEqual(
      savedEn,
    );
    await page.goto(url + base + '/' + top.id + '/edit');
    await expect(draft).not.toHaveAttribute('open', '');
    await expect(
      form.getByRole('button', { name: 'Generate other language' }),
    ).toBeDisabled();
    await input('Source language').selectOption('en');
    await expect(form.getByText('Unsaved changes')).toBeHidden();
    const summary = draft.locator('summary');
    await expect(
      summary.getByText('Bahasa Indonesia', { exact: true }),
    ).toBeVisible();
    await expect(summary.getByText('Saved', { exact: true })).toBeVisible();
    await expect(summary.getByText('Edit', { exact: true })).toBeVisible();
    await summary.press('Enter');
    await expect(summary.getByText('Collapse', { exact: true })).toBeVisible();
    await summary.press('Space');
    await expect(draft).not.toHaveAttribute('open', '');
    await summary.press('Enter');
    await draft.getByRole('button', { name: 'Regenerate Indonesian' }).click();
    await expect(confirmation).toContainText(
      'Regeneration keeps the existing public category URL.',
    );
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    expect(calls).toHaveLength(1);
    await expect(target('Name')).toHaveValue('TOP');
    fail = true;
    await draft.getByRole('button', { name: 'Regenerate Indonesian' }).click();
    await confirmation
      .getByRole('button', { name: 'Regenerate Indonesian' })
      .click();
    await expect(
      form.getByText(
        'Translation could not be generated. Your category content has not been changed.',
      ),
    ).toBeVisible();
    await expect(input('Name')).toHaveValue('TOP');
    await expect(target('Name')).toHaveValue('TOP');
    fail = false;
    await draft.getByRole('button', { name: 'Regenerate Indonesian' }).click();
    await confirmation
      .getByRole('button', { name: 'Regenerate Indonesian' })
      .click();
    await expect(target('Name')).toHaveValue('ATASAN');
    await expect(target('Slug')).toHaveValue('top');
    await expect(form.getByText('Unsaved changes')).toBeVisible();
    expect((await catalog.categoryTranslationFor(top.id, 'id'))?.name).toBe(
      'TOP',
    );
    expect(calls.at(-1)?.source).toBe('en');

    await target('Slug').fill('reserved-category-slug');
    await input('Parent category').selectOption(parent.id);
    await input('Status').selectOption('hidden');
    await input('Sort order').fill('9');
    await expect(
      form.getByText(
        'Saving this slug change will change an existing public category URL.',
      ),
    ).toBeVisible();
    await save.click();
    await expect(target('Slug')).toHaveAttribute('aria-invalid', 'true');
    await expect(target('Slug')).toBeFocused();
    await expect(target('Name')).toHaveValue('ATASAN');
    await expect(input('Parent category')).toHaveValue(parent.id);
    expect(await catalog.category(top.id)).toEqual(top);
    expect((await catalog.categoryTranslationFor(top.id, 'id'))?.name).toBe(
      'TOP',
    );

    await input('Parent category').selectOption('');
    await input('Status').selectOption('active');
    await input('Sort order').fill('3');
    await target('Slug').fill('atasan');
    await save.click();
    await expect(page).toHaveURL(url + base);
    expect(await catalog.category(top.id)).toMatchObject({
      parentId: null,
      status: 'active',
      sortOrder: 3,
    });
    await page.goto(url + '/collections');
    await enNav.getByRole('link', { name: 'TOP', exact: true }).click();
    await expect(page).toHaveURL(url + '/category/top');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('TOP');
    await page.goto(url + '/id/koleksi');
    await idNav.getByRole('link', { name: 'ATASAN', exact: true }).click();
    await expect(page).toHaveURL(url + '/id/kategori/atasan');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('ATASAN');
    await expect(page.locator('.page-intro')).toContainText(
      'Koleksi atasan LOKKA.',
    );
    await expect(page).toHaveTitle('Atasan LOKKA | LOKKA');

    const missing = await page.request.post(url + base + '/' + top.id, {
      form: {
        csrf,
        name: 'TOP',
        status: 'active',
        contentSource: 'en',
        'translation-name': '',
      },
    });
    expect(missing.status()).toBe(422);
    expect(await missing.text()).toMatch(
      /id="category-translation-name"[^>]+aria-invalid="true"/,
    );
  } finally {
    await app.close();
    await fixture.cleanup();
  }
});
