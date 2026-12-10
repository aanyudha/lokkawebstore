import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import sharp from 'sharp';
import { buildApp } from '../../src/app.js';
import { readEnv } from '../../src/config/env.js';
import { createCatalog } from '../../src/modules/catalog/service.js';
import { LocalCatalogImageStorage } from '../../src/modules/catalog/storage.js';
import { investorFixture } from '../helpers/investor-fixture.js';

test('product editor protects independent changes and keeps their save actions local', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const fixture = await investorFixture();
  const url = 'http://127.0.0.1:3056';
  const storage = new LocalCatalogImageStorage(
    `storage/browser/editor-${randomUUID()}`,
  );
  const catalog = createCatalog(fixture.db, storage);
  const env = readEnv({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: fixture.url,
    APP_URL: url,
    HOST: '127.0.0.1',
    PORT: '3056',
    CATALOG_STORAGE_ROOT: storage.root,
  });
  const app = await buildApp(env, {
    database: { ...fixture.database, close: async () => {} },
    logger: false,
  });
  let productId: string | undefined;
  const posts: string[] = [];
  const pageErrors: string[] = [];
  const nativeDialogs: string[] = [];
  let dismissUnload = false;
  page.on('request', (request) => {
    if (request.method() === 'POST')
      posts.push(new URL(request.url()).pathname);
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type());
    if (dismissUnload) await dialog.dismiss();
    else await dialog.accept();
  });

  try {
    await app.listen({ host: env.host, port: env.port });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url + '/admin/login');
    await page.getByLabel('Email', { exact: true }).fill(fixture.admin.email);
    await page
      .getByLabel('Password', { exact: true })
      .fill('temporary-investor-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.goto(url + '/admin/products/new');

    const details = page.getByRole('region', { name: 'Product Details' });
    const variants = page.getByRole('region', { name: 'Variants' });
    const images = page.getByRole('region', { name: 'Product Images' });
    const saveDetails = details.getByRole('button', {
      name: 'Save product details',
    });
    const newVariant = variants.getByRole('form', {
      name: 'Add variant',
      exact: true,
    });
    const upload = images.getByRole('form', { name: 'Upload images' });
    const file = upload.getByLabel('Choose files');
    const warning = page.getByRole('dialog', { name: 'Unsaved changes' });
    const discard = warning.getByRole('button', {
      name: 'Continue and discard',
    });

    await expect(variants).toHaveCount(0);
    await expect(images).toHaveCount(0);
    await expect(details).toContainText(
      'Save product details first. You can add variants and images afterward.',
    );
    await details
      .getByLabel('Name', { exact: true })
      .fill('Arunika editor test');
    await saveDetails.click();
    await expect(details.getByRole('status')).toHaveText(
      'Product details saved.',
    );
    await expect(details).toContainText(
      'Add at least one variant, upload product images, and activate when ready.',
    );
    productId = new URL(page.url()).pathname.split('/')[3]!;
    const editUrl = `${url}/admin/products/${productId}/edit`;

    await expect(page.locator('[data-editor-dirty]:visible')).toHaveCount(0);
    const selection = upload.locator('#product-image-selection');
    await expect(selection).toBeEmpty();
    // Model a restored FileList without a trusted file picker change.
    await file.evaluate((input: HTMLInputElement) => {
      const restored = new DataTransfer();
      restored.items.add(new File(['restored'], 'restored.png'));
      input.files = restored.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true }),
      );
    });
    await expect(file).toHaveValue(/restored\.png$/);
    await expect(selection).toBeEmpty();
    await expect(upload.locator('[data-editor-dirty]')).toBeHidden();
    await saveDetails.click();
    await expect(page).toHaveURL(editUrl + '?saved=details');
    await expect(warning).toBeHidden();
    expect(nativeDialogs).toEqual([]);

    const variantName = newVariant.getByLabel('Variant name');
    await variantName.fill('All Size');
    await newVariant.getByLabel('SKU', { exact: true }).fill('ARUNIKA-001');
    await newVariant
      .getByLabel('Price (Rupiah)', { exact: true })
      .fill('850000');
    await newVariant
      .getByLabel('Status', { exact: true })
      .selectOption('active');
    const beforeWarning = posts.length;
    await details.getByLabel('Name', { exact: true }).press('Enter');
    await expect(warning).toContainText('discard those variant changes');
    const reviewVariant = warning.getByRole('button', {
      name: 'Save variant first',
    });
    await expect(reviewVariant).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(warning).toBeHidden();
    await expect(saveDetails).toBeFocused();
    await saveDetails.click();
    await reviewVariant.click();
    await expect(variantName).toBeFocused();
    await expect(variantName).toBeInViewport();
    await expect(variantName).toHaveValue('All Size');
    expect(posts).toHaveLength(beforeWarning);

    await mkdir(testInfo.outputDir, { recursive: true });
    const image = testInfo.outputPath('editor.png');
    await sharp({
      create: { width: 40, height: 60, channels: 3, background: '#d8d2c9' },
    })
      .png()
      .toFile(image);
    // Selecting a file by path uses Chromium's trusted file-input events.
    await file.setInputFiles(image);
    await page.evaluate(() => {
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true }),
      );
    });
    await expect(
      upload.getByText('1 image selected · Not uploaded yet'),
    ).toBeVisible();
    await saveDetails.click();
    await expect(
      warning.getByRole('button', { name: 'Go to New variant' }),
    ).toBeVisible();
    await warning.getByRole('button', { name: 'Go to Product images' }).click();
    await expect(file).toBeFocused();
    await expect(file).toHaveValue(/editor\.png$/);
    const uploadAltText = upload.getByLabel('Alt text');
    await uploadAltText.fill('Pending alt text');
    await file.setInputFiles([]);
    await expect(selection).toBeEmpty();
    await expect(upload.locator('[data-editor-dirty]')).toBeVisible();
    await uploadAltText.fill('');
    await expect(upload.locator('[data-editor-dirty]')).toBeHidden();

    dismissUnload = true;
    const nativePrompt = page.waitForEvent('dialog');
    await page.evaluate(() => setTimeout(() => location.reload(), 0));
    expect((await nativePrompt).type()).toBe('beforeunload');
    await expect(variantName).toHaveValue('All Size');
    dismissUnload = false;

    await newVariant.getByRole('button', { name: 'Add variant' }).click();
    await expect(variants.getByRole('status')).toHaveText('Variant saved.');
    const savedVariant = variants.getByRole('form', {
      name: 'Variant · All Size',
    });
    await expect(savedVariant.getByText('SKU ARUNIKA-001')).toBeVisible();
    expect(nativeDialogs).toEqual(['beforeunload']);

    await file.setInputFiles(image);
    await saveDetails.click();
    await expect(warning).toContainText(
      'You selected images that have not been uploaded yet.',
    );
    await warning.getByRole('button', { name: 'Go to image upload' }).click();
    await expect(file).toBeFocused();
    await expect(file).toHaveValue(/editor\.png$/);
    await upload.getByRole('button', { name: 'Upload images' }).click();
    await expect(images.getByRole('status')).toHaveText('Images uploaded.');

    for (const [width, height] of [
      [390, 844],
      [768, 1024],
      [1440, 900],
      [1920, 1080],
    ] as const) {
      await page.setViewportSize({ width: width, height: height });
      await expect(
        details.getByRole('heading', { name: 'Product Details' }),
      ).toBeVisible();
      await expect(
        newVariant.getByRole('button', { name: 'Add variant' }),
      ).toBeVisible();
      await expect(
        upload.getByRole('button', { name: 'Upload images' }),
      ).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      const screenshot = await page.screenshot({
        path: testInfo.outputPath(`product-editor-${width}x${height}.png`),
        fullPage: true,
      });
      await testInfo.attach(`Editor ${width}×${height}`, {
        body: screenshot,
        contentType: 'image/png',
      });
    }
    await page.setViewportSize({ width: 390, height: 844 });

    await savedVariant.getByLabel('Variant name').fill('Changed saved variant');
    const imageDetails = images.getByRole('form', { name: 'Image 1 details' });
    await imageDetails.getByLabel('Primary image').setChecked(false);
    await imageDetails.getByLabel('Alt text').fill('Unsaved image description');
    await saveDetails.click();
    await expect(
      warning.getByRole('button', { name: 'Go to Image 1 details' }),
    ).toBeVisible();
    await warning
      .getByRole('button', { name: 'Go to Variant · All Size (ARUNIKA-001)' })
      .click();
    await expect(savedVariant.getByLabel('Variant name')).toBeFocused();
    await savedVariant.getByLabel('Variant name').fill('All Size');
    await imageDetails.getByLabel('Primary image').setChecked(true);
    await imageDetails.getByLabel('Alt text').fill('');
    await expect(page.locator('[data-editor-dirty]:visible')).toHaveCount(0);

    await savedVariant.getByLabel('Unit', { exact: true }).fill('piece');
    await savedVariant.getByRole('button', { name: 'Save variant' }).click();
    await expect(variants.getByRole('status')).toHaveText('Variant saved.');
    await expect(savedVariant.getByLabel('Unit', { exact: true })).toHaveValue(
      'piece',
    );

    await variantName.fill('Discarded variant');
    await details
      .getByLabel('Short description', { exact: true })
      .fill('Saved product details');
    await saveDetails.click();
    await discard.click();
    await expect(page).toHaveURL(editUrl + '?saved=details');
    await expect(details.getByRole('status')).toHaveText(
      'Product details saved.',
    );
    await expect(variantName).toHaveValue('');
    expect((await catalog.product(productId)).shortDescription).toBe(
      'Saved product details',
    );
    const related = await catalog.relations([productId]);
    expect(related.variants).toHaveLength(1);
    expect(related.images).toHaveLength(1);
    await page.reload();
    expect(nativeDialogs).toEqual(['beforeunload']);
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
    if (productId) {
      const { images } = await catalog.relations([productId]);
      await Promise.all(
        images.map((image) => storage.remove(image.storageKey)),
      );
    }
    await fixture.cleanup();
  }
});
