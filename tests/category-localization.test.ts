import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { readEnv } from '../src/config/env.js';
import {
  categories,
  categoryTranslations,
  vendors,
} from '../src/db/schema/index.js';
import { supportedLocaleCodes } from '../src/i18n/index.js';
import { createCatalog } from '../src/modules/catalog/service.js';
import { LocalCatalogImageStorage } from '../src/modules/catalog/storage.js';
import { commercialDatabase } from './helpers/commercial-database.js';

let fixture: Awaited<ReturnType<typeof commercialDatabase>>;
let catalog: ReturnType<typeof createCatalog>;
const run = promisify(execFile);
const top = {
  name: 'TOP',
  slug: 'top',
  status: 'active',
  shortDescription: 'Base description',
  seoTitle: 'Base title',
  seoDescription: '',
};

beforeAll(async () => {
  fixture = await commercialDatabase();
  catalog = createCatalog(
    fixture.database.db,
    new LocalCatalogImageStorage('storage/tests/category-localization'),
  );
  await fixture.database.db
    .insert(vendors)
    .values({ slug: 'lokka', name: 'LOKKA', status: 'active' });
}, 30_000);
afterAll(async () => fixture?.cleanup(), 30_000);

it('creates a fallback in every locale and updates only fields that still match the old base', async () => {
  const saved = await catalog.saveCategory(top);
  const db = fixture.database.db;
  expect(
    await db.select().from(categories).where(eq(categories.slug, 'top')),
  ).toEqual([saved]);
  const initial = await db
    .select()
    .from(categoryTranslations)
    .where(eq(categoryTranslations.categoryId, saved.id));
  expect(initial.map(({ locale }) => locale).sort()).toEqual(
    [...supportedLocaleCodes].sort(),
  );
  for (const locale of supportedLocaleCodes) {
    const localized = await catalog.categoryListLocale(locale);
    expect(
      localized.find(({ category }) => category.id === saved.id)?.translation,
    ).toMatchObject({
      name: 'TOP',
      slug: 'top',
      shortDescription: 'Base description',
      seoTitle: 'Base title',
      seoDescription: null,
    });
  }

  await catalog.saveCategoryTranslation(saved.id, 'id', {
    name: 'ATASAN',
    slug: 'atasan',
    shortDescription: 'Deskripsi Indonesia',
    seoTitle: 'Base title',
    seoDescription: 'Deskripsi SEO Indonesia',
  });
  const edited = {
    ...top,
    name: 'TOPS',
    slug: 'tops',
    shortDescription: 'Updated description',
    seoTitle: 'Updated title',
    seoDescription: 'Updated SEO description',
  };
  await catalog.saveCategory(edited, saved.id);
  expect(await catalog.categoryTranslationFor(saved.id, 'en')).toMatchObject({
    name: edited.name,
    slug: edited.slug,
    shortDescription: edited.shortDescription,
    seoTitle: edited.seoTitle,
    seoDescription: edited.seoDescription,
  });
  expect(await catalog.categoryTranslationFor(saved.id, 'id')).toMatchObject({
    name: 'ATASAN',
    slug: 'atasan',
    shortDescription: 'Deskripsi Indonesia',
    seoTitle: edited.seoTitle,
    seoDescription: 'Deskripsi SEO Indonesia',
  });
  await catalog.saveCategory({ ...edited, status: 'hidden' }, saved.id);
  for (const locale of supportedLocaleCodes)
    expect(
      (await catalog.categoryListLocale(locale)).some(
        ({ category }) => category.id === saved.id,
      ),
    ).toBe(false);
});

it('rolls back the base write and all fallback writes when a localized slug is taken', async () => {
  const db = fixture.database.db;
  const holder = await catalog.saveCategory({
    ...top,
    name: 'Holder',
    slug: 'holder',
  });
  await catalog.saveCategoryTranslation(holder.id, 'id', {
    name: 'Reserved URL',
    slug: 'claimed-category',
  });
  const next = { ...top, name: 'New category', slug: 'claimed-category' };
  await expect(catalog.saveCategory(next)).rejects.toMatchObject({
    field: 'slug',
    statusCode: 422,
  });
  expect(
    await db.select().from(categories).where(eq(categories.slug, next.slug)),
  ).toEqual([]);
  expect(
    (
      await db
        .select()
        .from(categoryTranslations)
        .where(eq(categoryTranslations.slug, next.slug))
    ).map(({ categoryId, locale }) => ({ categoryId, locale })),
  ).toEqual([{ categoryId: holder.id, locale: 'id' }]);

  const previous = await catalog.saveCategory({
    ...top,
    name: 'Before',
    slug: 'before-edit',
  });
  const translations = await db
    .select()
    .from(categoryTranslations)
    .where(eq(categoryTranslations.categoryId, previous.id));
  await expect(catalog.saveCategory(next, previous.id)).rejects.toMatchObject({
    field: 'slug',
    statusCode: 422,
  });
  expect(
    await db.select().from(categories).where(eq(categories.id, previous.id)),
  ).toEqual([previous]);
  expect(
    await db
      .select()
      .from(categoryTranslations)
      .where(eq(categoryTranslations.categoryId, previous.id)),
  ).toEqual(translations);
});

it('previews and repairs legacy TOP and partial categories without overwriting translations', async () => {
  const db = fixture.database.db;
  const complete = await catalog.saveCategory({
    ...top,
    name: 'Complete',
    slug: 'complete',
  });
  const [partial, legacy] = await db
    .insert(categories)
    .values([
      { name: 'Partial', slug: 'partial', status: 'active' },
      {
        name: 'TOP',
        slug: 'top',
        status: 'active',
        shortDescription: 'Legacy copy',
        seoTitle: 'Legacy title',
      },
    ])
    .returning();
  const custom = await catalog.saveCategoryTranslation(partial!.id, 'id', {
    name: 'Terjemahan kustom',
    slug: 'terjemahan-kustom',
  });
  const command = (...args: string[]) =>
    run(
      process.execPath,
      ['--import', 'tsx', 'src/db/repair-category-translations.ts', ...args],
      {
        env: { ...process.env, DATABASE_URL: fixture.url },
        timeout: 10_000,
      },
    );
  const orderedTranslations = () =>
    db.select().from(categoryTranslations).orderBy(categoryTranslations.id);
  const original = await orderedTranslations();
  expect(JSON.parse((await command()).stdout)).toEqual({
    missing: 3,
    inserted: 0,
    remaining: 3,
  });
  expect(await orderedTranslations()).toEqual(original);
  expect(JSON.parse((await command('--apply')).stdout)).toEqual({
    missing: 3,
    inserted: 3,
    remaining: 0,
  });
  const repaired = await orderedTranslations();
  expect(repaired).toEqual(expect.arrayContaining(original));
  expect(repaired.filter((row) => row.categoryId === complete.id)).toHaveLength(
    2,
  );
  expect(await catalog.categoryTranslationFor(partial!.id, 'id')).toEqual(
    custom,
  );
  expect(await catalog.categoryTranslationFor(partial!.id, 'en')).toMatchObject(
    { name: 'Partial', slug: 'partial' },
  );
  for (const locale of supportedLocaleCodes) {
    const localized = await catalog.categoryListLocale(locale);
    expect(
      localized.find(({ category }) => category.id === legacy!.id)?.translation,
    ).toMatchObject({
      name: 'TOP',
      slug: 'top',
      shortDescription: 'Legacy copy',
      seoTitle: 'Legacy title',
      seoDescription: null,
    });
  }
  expect(JSON.parse((await command('--apply')).stdout)).toEqual({
    missing: 0,
    inserted: 0,
    remaining: 0,
  });
  expect(await orderedTranslations()).toEqual(repaired);

  const app = await buildApp(
    readEnv({ ...process.env, NODE_ENV: 'test', DATABASE_URL: fixture.url }),
    { database: { ...fixture.database, close: async () => {} }, logger: false },
  );
  try {
    for (const [collection, category] of [
      ['/collections', '/category/top'],
      ['/id/koleksi', '/id/kategori/top'],
    ]) {
      const collectionResponse = await app.inject(collection!);
      expect(collectionResponse.statusCode).toBe(200);
      expect(collectionResponse.body).toContain(`href="${category}"`);
      const categoryResponse = await app.inject(category!);
      expect(categoryResponse.statusCode).toBe(200);
      expect(categoryResponse.body).toContain('<h1>TOP</h1>');
    }
  } finally {
    await app.close();
  }

  const owner = await catalog.saveCategory({
    ...top,
    name: 'Other category',
    slug: 'other-category',
  });
  const reserved = await catalog.saveCategoryTranslation(owner.id, 'id', {
    name: 'Reserved legacy slug',
    slug: 'legacy-collision',
  });
  const [blocked] = await db
    .insert(categories)
    .values({
      name: 'Legacy collision',
      slug: 'legacy-collision',
      status: 'active',
    })
    .returning();
  await expect(command('--apply')).rejects.toMatchObject({
    code: 1,
    stdout: expect.stringContaining('{"missing":2,"inserted":1,"remaining":1}'),
  });
  expect(await catalog.categoryTranslationFor(blocked!.id, 'en')).toMatchObject(
    { slug: 'legacy-collision' },
  );
  expect(await catalog.categoryTranslationFor(blocked!.id, 'id')).toBeNull();
  expect(await catalog.categoryTranslationFor(owner.id, 'id')).toEqual(
    reserved,
  );
  expect(await orderedTranslations()).toEqual(expect.arrayContaining(repaired));
}, 30_000);
