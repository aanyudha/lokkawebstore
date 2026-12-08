import { expect, test, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { createCustomerAuth } from '../../src/modules/customer/service.js';
import { EVENT_VIDEO_MAX_DURATION_SECONDS } from '../../src/modules/storefront/event-media.js';
import { registerVerifiedFixture } from '../helpers/customer-email-fixture.js';
import {
  eventBase,
  eventFixture,
  eventForm,
  eventPassword,
} from '../helpers/event-fixture.js';

const eventPath = '/events/' + eventForm.slug;
const admin = '/admin/settings/events';
const campaign = {
  ...eventForm,
  popupEnabled: 'on',
  popupHeadlineEn: 'See the collection in person',
  popupHeadlineId: 'Lihat koleksinya langsung',
  popupBodyEn: 'Meet the LOKKA team at the atrium.',
  popupBodyId: 'Temui tim LOKKA di atrium.',
};

async function go(page: Page, path: string) {
  const response = await page.goto(eventBase + path);
  await expect(page.locator('html')).toHaveAttribute('data-assets', 'ready');
  return response;
}
async function delay(page: Page) {
  await page.clock.fastForward(3100);
}
const dialog = (page: Page) => page.locator('[data-event-campaign]');
const strip = (page: Page) => page.locator('.event-announcement');

test('event editor points staff to the invalid field on save and publish', async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const f = await eventFixture();
  try {
    await f.app.listen({ host: '127.0.0.1', port: 3076 });
    await page.goto(eventBase + '/admin/login');
    await page.getByLabel('Email', { exact: true }).fill(f.admin.email);
    await page.getByLabel('Password', { exact: true }).fill(eventPassword);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });

    async function reject(
      button: string,
      path: string,
      id: string,
      message: string,
    ) {
      const response = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === path && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: button, exact: true }).click();
      expect((await response).status()).toBe(422);
      await expect(page).toHaveURL(eventBase + path);
      await expect(
        page.getByRole('navigation', { name: 'Breadcrumb' }),
      ).toContainText('Marketing');
      await expect(
        page.locator('#admin-sidebar [aria-current="page"]'),
      ).toHaveAttribute('href', admin);
      const control = page.locator('#' + id);
      const summary = page.getByRole('alert');
      await expect(summary).toContainText('Periksa formulir.');
      await expect(summary).toContainText(message);
      await expect(summary.getByRole('link')).toHaveAttribute('href', '#' + id);
      await expect(page.locator('[aria-invalid="true"]')).toHaveCount(1);
      await expect(control).toHaveAttribute('aria-invalid', 'true');
      await expect(control).toHaveAttribute('aria-describedby', id + '-error');
      await expect(page.locator('#' + id + '-error')).toHaveText(message);
      await expect(control).toBeFocused();
      await expect(control).toBeInViewport();
    }

    for (const [name, label] of [
      ['titleEn', 'English title'],
      ['titleId', 'Indonesian title'],
      ['announcementEn', 'English announcement'],
      ['announcementId', 'Indonesian announcement'],
      ['descriptionEn', 'English description'],
      ['descriptionId', 'Indonesian description'],
      ['popupHeadlineEn', 'English campaign headline'],
      ['popupHeadlineId', 'Indonesian campaign headline'],
    ]) {
      const event = await f.events.save(
        { ...campaign, slug: 'missing-' + name!.toLowerCase(), [name!]: '' },
        f.admin.id,
      );
      const path = admin + '/' + event.id;
      await go(page, path + '/edit');
      await expect(page.locator('[aria-invalid]')).toHaveCount(0);
      await reject(
        'Publish',
        path + '/publish',
        'event-' + name,
        'Enter the ' + label + ' before publishing.',
      );
    }

    for (const media of ['image', 'video']) {
      const event = await f.events.save(
        { ...campaign, slug: 'missing-' + media, popupMediaType: media },
        f.admin.id,
      );
      const path = admin + '/' + event.id;
      await go(page, path + '/edit');
      const venue = page.locator('[name="venueDetail"]');
      await venue.fill('Pending venue edit');
      const frequency = page.locator('[name="popupFrequency"]');
      await frequency.selectOption('session');
      const uploadId = 'popup-' + media + '-upload';
      await reject(
        'Publish',
        path + '/publish',
        uploadId,
        'Upload the selected campaign ' + media + ' before publishing.',
      );
      await expect(
        page.locator('.field-error-card').locator('#' + uploadId),
      ).toBeVisible();
      await expect(page.locator('[name="popupMediaType"]')).toHaveValue(media);
      await expect(page.locator('[name="popupEnabled"]')).toBeChecked();
      await expect(venue).toHaveValue('Pending venue edit');
      await expect(frequency).toHaveValue('session');
      expect(await f.events.get(event.id)).toMatchObject({
        status: 'draft',
        venueDetail: campaign.venueDetail,
        popupFrequency: 'day',
      });
      await page.getByRole('alert').getByRole('link').click();
      await expect(page.locator('#' + uploadId)).toBeFocused();
      await page.screenshot({
        path: info.outputPath('invalid-campaign-' + media + '.png'),
      });
    }

    const event = await f.events.save(
      { ...campaign, slug: 'invalid-save' },
      f.admin.id,
    );
    const path = admin + '/' + event.id;
    await go(page, path + '/edit');
    const endsAt = page.locator('[name="endsAt"]');
    await endsAt.fill('2026-12-11T10:00');
    await reject(
      'Save changes',
      path,
      'event-endsAt',
      'The event end must be on or after the start.',
    );
    await expect(endsAt).toHaveValue('2026-12-11T10:00');
    await endsAt.fill(campaign.endsAt);
    const maps = page.locator('[name="mapsUrl"]');
    await maps.fill('http://maps.example.test');
    await reject(
      'Save changes',
      path,
      'event-mapsUrl',
      'Enter an HTTPS directions link without embedded credentials.',
    );
    await expect(maps).toHaveValue('http://maps.example.test');
    await maps.fill(campaign.mapsUrl);
    await maps.press('Enter');
    await expect(page).toHaveURL(eventBase + path + '/edit');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(maps).not.toBeFocused();
  } finally {
    await f.close();
  }
});

test('Back Office creates and previews a bilingual announcement, then storefront renders the strip and detail at four sizes', async ({
  browser,
  page: desktopPage,
}, info) => {
  test.setTimeout(90000);
  const f = await eventFixture();
  const mobile = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  const mobilePage = await mobile.newPage();
  await mobile.addInitScript(() => {
    document.addEventListener('animationstart', (event) => {
      if (event.animationName !== 'event-announcement-nudge') return;
      const arrow = event.target as HTMLElement;
      arrow.getAnimations()[0]?.pause();
    });
  });
  const page = desktopPage;
  const failures: string[] = [];
  for (const view of [desktopPage, mobilePage]) {
    view.on('pageerror', (error) => failures.push(error.message));
    view.on('response', (response) => {
      if (
        response.status() >= 400 &&
        ['image', 'script', 'stylesheet'].includes(
          response.request().resourceType(),
        )
      )
        failures.push(response.url());
    });
  }
  try {
    await f.app.listen({ host: '127.0.0.1', port: 3076 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await go(page, '/');
    await expect(strip(page)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('1440-no-event.png') });
    await page.goto(eventBase + '/admin/login');
    await page.getByLabel('Email', { exact: true }).fill(f.admin.email);
    await page.getByLabel('Password', { exact: true }).fill(eventPassword);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.goto(eventBase + admin + '/new');
    const titleEn =
      eventForm.titleEn +
      ' — The December Exhibition and a Preview of the New Indonesian Collection';
    const venueName =
      'Plaza Ambarrukmo Mall, Ground Floor Atrium and Exhibition Pavilion, Yogyakarta';
    for (const [name, value] of Object.entries({
      ...campaign,
      titleEn,
      venueName,
      announcementEn:
        campaign.announcementEn +
        ' for a preview of the new December collection and a week of conversations at the Ground Floor Atrium.',
    })) {
      if (name === 'popupEnabled') continue;
      await page.locator('[name="' + name + '"]').fill(value);
    }
    await page.getByRole('button', { name: 'Create draft' }).click();
    await expect(page).toHaveURL(/\/settings\/events\/.+\/edit$/);
    await expect(page.locator('.event-campaign-preview')).toContainText(
      campaign.popupHeadlineEn,
    );
    const eventId = new URL(page.url()).pathname.split('/').at(-2)!;
    const editPath = `${admin}/${eventId}/edit`;
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      for (const path of [admin, admin + '/new', editPath]) {
        expect((await go(page, path))?.status()).toBe(200);
        await expect(page).toHaveURL(eventBase + path);
        await expect(
          page.getByRole('navigation', { name: 'Breadcrumb' }),
        ).toContainText('Marketing');
        const menu = page.getByRole('button', { name: 'Menu', exact: true });
        if (viewport.width < 1024) {
          await menu.click();
          await expect(
            page.getByRole('dialog', { name: 'Back office navigation' }),
          ).toBeVisible();
        } else {
          await expect(menu).toBeHidden();
        }
        const nav = page.getByRole('navigation', {
          name: 'Admin',
          exact: true,
        });
        const sections = nav.locator('.sidebar-section');
        await expect(sections.locator('.sidebar-section-title')).toHaveText([
          'Overview',
          'Products',
          'Sales',
          'Marketing',
          'Finance',
          'Reports',
          'Settings',
        ]);
        const eventsLink = nav.getByRole('link', {
          name: 'Events & Announcements',
          exact: true,
        });
        await expect(eventsLink).toHaveCount(1);
        await expect(eventsLink).toHaveAttribute('href', admin);
        await expect(eventsLink).toHaveAttribute('aria-current', 'page');
        await expect(eventsLink).toBeInViewport();
        await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
        await expect(sections.nth(3).getByRole('link')).toHaveText(
          'Events & Announcements',
        );
        await expect(sections.last().getByRole('link')).toHaveText([
          'Homepage',
          'Fulfillment',
        ]);
        expect(
          await nav.evaluate((element) => element.scrollWidth),
        ).toBeLessThanOrEqual(
          await nav.evaluate((element) => element.clientWidth),
        );
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(viewport.width);
        if (path === editPath)
          await page.screenshot({
            path: info.outputPath(`${viewport.width}-marketing-navigation.png`),
          });
        if (viewport.width < 1024) {
          await page.keyboard.press('Escape');
          await expect(menu).toBeFocused();
        }
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await go(page, editPath);
    await expect(page.locator('.status-badge').first()).toHaveText('draft');
    await expect(page.getByRole('button', { name: 'Publish' })).toBeVisible();
    expect((await page.request.get(eventBase + eventPath)).status()).toBe(404);
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(page.locator('.status-badge').first()).toHaveText('published');
    expect((await f.events.get(eventId)).popupEnabled).toBe(false);
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1920, height: 1080 },
      { width: 1024, height: 768 },
      { width: 390, height: 844 },
    ]) {
      const page = viewport.width === 390 ? mobilePage : desktopPage;
      await page.setViewportSize(viewport);
      for (const [home, path, title] of [
        ['/', eventPath, titleEn],
        ['/id', '/id/acara/' + eventForm.slug, eventForm.titleId],
      ]) {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await go(page, home!);
        await expect(strip(page)).toBeVisible();
        const link = strip(page).getByRole('link');
        const arrow = link.locator('.event-announcement-arrow');
        const dot = link.locator('.event-announcement-dot');
        await expect(link).toHaveAttribute('href', path!);
        await expect(link).toHaveAccessibleName(
          home === '/id' ? /Lihat acara/ : /View event/,
        );
        await expect(link.locator('.event-announcement-meta')).toContainText(
          venueName,
        );
        await expect(dot).toBeInViewport({ ratio: 1 });
        await expect(arrow).toBeInViewport({ ratio: 1 });
        const geometry = () =>
          strip(page).evaluate((node) => ({
            height: node.getBoundingClientRect().height,
            contentTop: node.nextElementSibling?.getBoundingClientRect().top,
          }));
        const withMotion = await geometry();
        expect(
          await strip(page).evaluate(
            (node) =>
              node.getBoundingClientRect().top >=
              node.previousElementSibling!.getBoundingClientRect().bottom,
          ),
        ).toBe(true);
        expect(
          await dot.evaluate((node) => {
            const style = getComputedStyle(node, '::after');
            return [style.animationName, style.animationDuration];
          }),
        ).toEqual(['event-announcement-pulse', '4s']);
        await expect(dot).toHaveCSS('color', 'rgb(61, 43, 31)');
        await expect(arrow).toHaveCSS('animation-iteration-count', '1');
        await expect(link.locator('.event-announcement-primary')).toHaveCSS(
          'animation-duration',
          '0.36s',
        );
        await expect(dialog(page)).toHaveCount(0);
        expect(
          await strip(page).evaluate((node) =>
            node.previousElementSibling?.matches('.site-header'),
          ),
        ).toBe(true);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(viewport.width);
        if (viewport.width === 390) {
          expect(
            await page.evaluate(
              () =>
                matchMedia('(prefers-reduced-motion: no-preference)').matches,
            ),
          ).toBe(true);
          await expect
            .poll(() =>
              arrow.evaluate((node) =>
                node
                  .getAnimations()
                  .some((animation) => animation.playState === 'paused'),
              ),
            )
            .toBe(true);
          const motion = await link.evaluate(async (node) => {
            const animations = node.getAnimations({ subtree: true });
            const pulse = animations.find(
              (animation) =>
                animation instanceof CSSAnimation &&
                animation.animationName === 'event-announcement-pulse',
            )!;
            const nudge = animations.find(
              (animation) =>
                animation instanceof CSSAnimation &&
                animation.animationName === 'event-announcement-nudge',
            )!;
            const ring = node.querySelector('.event-announcement-dot')!;
            const arrow = node.querySelector('.event-announcement-arrow')!;
            const pulseWasRunning = pulse.playState === 'running';
            pulse.pause();
            await pulse.ready;
            const pulseDelay = pulse.effect!.getTiming().delay ?? 0;
            const ringSamples = [0, 280, 800, 3000].map((time) => {
              pulse.currentTime = pulseDelay + time;
              const style = getComputedStyle(ring, '::after');
              return {
                opacity: Number(style.opacity),
                scale: new DOMMatrixReadOnly(style.transform).a,
              };
            });
            const { delay = 0, duration } = nudge.effect!.getComputedTiming();
            const arrowSamples = [0, 0.18, 0.45, 0.73, 0.95].map((progress) => {
              nudge.currentTime = delay + Number(duration) * progress;
              const transform = getComputedStyle(arrow).transform;
              return new DOMMatrixReadOnly(transform).e;
            });
            nudge.finish();
            pulse.currentTime = pulseDelay + 280;
            return {
              pulseWasRunning,
              ringSamples,
              arrowSamples,
              overflow: [
                ring.parentElement!,
                ring.parentElement!.parentElement!,
                node,
              ].map((element) => getComputedStyle(element).overflow),
            };
          });
          expect(motion.pulseWasRunning).toBe(true);
          expect(motion.ringSamples[0]).toEqual({ opacity: 0, scale: 0.8 });
          expect(motion.ringSamples[1]!.opacity).toBeCloseTo(0.56);
          expect(motion.ringSamples[2]!.scale).toBeGreaterThan(
            motion.ringSamples[1]!.scale,
          );
          expect(motion.ringSamples[2]!.opacity).toBeLessThan(
            motion.ringSamples[1]!.opacity,
          );
          expect(motion.ringSamples[3]).toEqual({ opacity: 0, scale: 1.9 });
          expect(motion.arrowSamples).toEqual([0, 3, 0, 3, 0]);
          expect(motion.overflow).toEqual(['visible', 'visible', 'visible']);
          await page.screenshot({
            path: info.outputPath(
              home === '/id'
                ? '390-id-pulse-peak.png'
                : '390-en-pulse-peak.png',
            ),
          });
          const menu = page.locator('[data-menu-toggle]');
          await menu.click();
          await expect(page.locator('#mobile-drawer')).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(page.locator('#mobile-drawer')).toBeHidden();
        }
        await link.focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        await expect(link).toBeFocused();
        await expect(link).toHaveCSS('outline-style', 'solid');
        await expect(arrow).toHaveCSS('translate', '4px');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        expect(
          await page.evaluate(
            () => matchMedia('(prefers-reduced-motion: reduce)').matches,
          ),
        ).toBe(true);
        expect(
          await strip(page).evaluate(
            (node) => node.getAnimations({ subtree: true }).length,
          ),
        ).toBe(0);
        await expect(link.locator('.event-announcement-cta')).toHaveCSS(
          'text-decoration-line',
          'underline',
        );
        await expect(link).toHaveCSS('outline-style', 'solid');
        await expect(arrow).toHaveCSS('translate', 'none');
        expect(await geometry()).toEqual(withMotion);
        await link.blur();
        await page.screenshot({
          path: info.outputPath(
            viewport.width +
              (home === '/id' ? '-id-strip.png' : '-en-strip.png'),
          ),
        });
        await link.click();
        await expect(page).toHaveURL(eventBase + path);
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(
          title!,
        );
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(viewport.width);
        await page.screenshot({
          path: info.outputPath(
            viewport.width +
              (home === '/id' ? '-id-detail.png' : '-en-detail.png'),
          ),
        });
      }
    }
    const customer = await registerVerifiedFixture(createCustomerAuth(f.db), {
      name: 'Cart customer',
      email: 'cart-customer@example.test',
      password: 'temporary-customer-password',
    });
    await mobile.addCookies([
      { name: 'lokka_customer', value: customer.sessionToken, url: eventBase },
      {
        name: 'lokka_customer_csrf',
        value: customer.csrfToken,
        url: eventBase,
      },
    ]);
    await mobilePage.setViewportSize({ width: 360, height: 800 });
    await go(mobilePage, '/cart');
    await expect(strip(mobilePage)).toBeVisible();
    await expect(
      mobilePage.locator('.event-announcement + .cart-page'),
    ).toBeVisible();
    await expect(strip(mobilePage).getByRole('link')).toHaveCSS(
      'padding-block-start',
      '8px',
    );
    await expect(
      mobilePage.getByRole('region', { name: 'Your cart is empty' }),
    ).toBeVisible();
    await mobilePage.screenshot({
      path: info.outputPath('360-cart-with-announcement.png'),
      fullPage: true,
    });
    expect(failures).toEqual([]);
  } finally {
    await mobile.close();
    await f.close();
  }
});

test('image campaign is lazy, optional, localized, accessible and capped by session or WIB day', async ({
  page,
}, info) => {
  test.setTimeout(75000);
  const f = await eventFixture();
  const rtl = new Date('2026-12-03T16:10:00Z');
  try {
    await f.app.listen({ host: '127.0.0.1', port: 3076 });
    const image = await sharp({
      create: { width: 480, height: 600, channels: 3, background: '#986f59' },
    })
      .png()
      .toBuffer();
    const settings = {
      ...campaign,
      popupMediaType: 'image',
      popupFrequency: 'session',
    };
    const e = await f.events.save(settings, f.admin.id);
    await f.events.changeMedia(e.id, 'popup-image', image, f.admin.id);
    await f.events.changeStatus(e.id, 'published', f.admin.id);
    await page.clock.install({ time: rtl });
    await page.setViewportSize({ width: 390, height: 844 });
    const mediaRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/media/events/')) mediaRequests.push(req.url());
    });
    await go(page, '/');
    const focus = page.locator('.site-header .header-cart');
    await focus.focus();
    await expect(dialog(page)).toBeHidden();
    expect(mediaRequests).toHaveLength(0);
    await page.clock.fastForward(1200);
    await expect(dialog(page)).toBeHidden();
    await delay(page);
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByRole('heading')).toHaveText(
      campaign.popupHeadlineEn,
    );
    await expect
      .poll(() =>
        dialog(page)
          .locator('img')
          .evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect(
      dialog(page).getByRole('button', { name: 'Close' }),
    ).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(dialog(page).getByRole('link')).toBeFocused();
    expect((await dialog(page).boundingBox())!.width).toBeLessThan(390);
    await page.screenshot({ path: info.outputPath('390-image-dialog.png') });
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(focus).toBeFocused();
    await expect(strip(page)).toBeVisible();
    await expect(
      strip(page).locator('.event-announcement-signal'),
    ).toBeVisible();
    await go(page, '/id/koleksi');
    await delay(page);
    await expect(dialog(page)).toBeHidden();
    expect(mediaRequests).toHaveLength(1);
    await f.events.save(
      { ...settings, popupHeadlineId: 'Edisi kampanye terbaru' },
      f.admin.id,
      e.id,
    );
    await go(page, '/id');
    await delay(page);
    await expect(dialog(page).getByRole('heading')).toHaveText(
      'Edisi kampanye terbaru',
    );
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(strip(page)).toContainText(eventForm.announcementId);

    await f.events.save(
      { ...settings, popupFrequency: 'day' },
      f.admin.id,
      e.id,
    );
    await go(page, '/');
    await delay(page);
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await go(page, '/collections');
    await delay(page);
    await expect(dialog(page)).toBeHidden();
    await page.clock.setSystemTime(new Date('2026-12-03T17:10:00Z'));
    await go(page, '/');
    await delay(page);
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');

    for (const path of [
      '/cart',
      '/cart/review',
      '/account/orders/unknown/payment',
      '/account/verify-email',
      '/account/login/verify',
      '/id/keranjang/review',
      '/id/akun/verifikasi-email',
      '/id/akun/masuk/verifikasi',
      eventPath,
      '/product/unknown',
      '/not-found',
    ]) {
      await go(page, path);
      await expect(dialog(page)).toHaveCount(0);
    }
    await f.events.save(
      { ...settings, displayUntil: '2000-01-01T00:00' },
      f.admin.id,
      e.id,
    );
    await go(page, '/');
    await delay(page);
    await expect(strip(page)).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
    expect((await page.request.get(eventBase + eventPath)).status()).toBe(404);
  } finally {
    await f.close();
  }
});

test('Back Office uploads and previews a full-length MP4 campaign that plays and respects reduced motion', async ({
  page,
}, info) => {
  test.setTimeout(270000);
  const f = await eventFixture();
  try {
    await f.app.listen({ host: '127.0.0.1', port: 3076 });
    const settings = {
      ...campaign,
      popupMediaType: 'video',
      popupFrequency: 'always',
    };
    const e = await f.events.save(settings, f.admin.id);
    await expect(
      f.events.changeMedia(
        e.id,
        'popup-video',
        Buffer.from('not an MP4'),
        f.admin.id,
      ),
    ).rejects.toThrow('Choose an MP4');
    const run = promisify(execFile);
    const duration = EVENT_VIDEO_MAX_DURATION_SECONDS;
    const inputPath = info.outputPath('source-campaign.mp4');
    await mkdir(dirname(inputPath), { recursive: true });
    await run(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `testsrc2=s=1920x1080:r=24:d=${duration}`,
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=440:duration=${duration - 1}`,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-threads',
        '2',
        '-pix_fmt',
        'yuv420p',
        '-b:v',
        '815k',
        '-minrate',
        '815k',
        '-maxrate',
        '815k',
        '-bufsize',
        '1630k',
        '-x264-params',
        'nal-hrd=cbr',
        '-c:a',
        'aac',
        '-b:a',
        '48k',
        '-metadata',
        'title=Fixture source title',
        '-movflags',
        '+faststart',
        inputPath,
      ],
      { timeout: 90000 },
    );
    const sourceProbe = await run('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      inputPath,
    ]);
    expect(Number(sourceProbe.stdout)).toBe(duration);
    const input = await readFile(inputPath);
    await rm(inputPath);
    expect(input.length).toBeGreaterThan(5_800_000);
    expect(input.length).toBeLessThan(6_900_000);
    await page.goto(eventBase + '/admin/login');
    await page.getByLabel('Email', { exact: true }).fill(f.admin.email);
    await page.getByLabel('Password', { exact: true }).fill(eventPassword);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.goto(eventBase + admin + '/' + e.id + '/edit');
    await expect(
      page.getByText(
        `Campaign video accepts MP4 up to ${duration} seconds and 50 MB.`,
        { exact: false },
      ),
    ).toBeVisible();
    await page.getByLabel('Campaign video', { exact: true }).setInputFiles({
      name: 'campaign.mp4',
      mimeType: 'video/mp4',
      buffer: input,
    });
    const uploadStarted = performance.now();
    const uploaded = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.url().endsWith('/media/popup-video'),
      { timeout: 190000 },
    );
    await page.getByRole('button', { name: 'Upload campaign video' }).click();
    expect((await uploaded).status()).toBe(303);
    const uploadedMs = Math.round(performance.now() - uploadStarted);
    const preview = page.locator('.event-campaign-preview video');
    await expect(preview).toBeVisible();
    await expect
      .poll(() => preview.evaluate((el: HTMLVideoElement) => el.duration))
      .toBe(duration);
    const record = await f.events.get(e.id);
    const outputPath = join(f.media.root, record.popupVideoKey! + '.mp4');
    const output = await readFile(outputPath);
    const { stdout: metadata } = await run('ffprobe', [
      '-v',
      'error',
      '-show_streams',
      '-show_chapters',
      '-show_format',
      '-of',
      'json',
      outputPath,
    ]);
    const infoOutput = JSON.parse(metadata) as object;
    expect(infoOutput).toMatchObject({
      streams: [
        {
          codec_name: 'h264',
          codec_type: 'video',
          pix_fmt: 'yuv420p',
          width: 960,
          height: 540,
          avg_frame_rate: '24/1',
        },
      ],
      chapters: [],
      format: { duration: duration.toFixed(6) },
    });
    expect(metadata).not.toContain('Fixture source title');
    expect(output.indexOf('moov')).toBeGreaterThan(0);
    expect(output.indexOf('moov')).toBeLessThan(output.indexOf('mdat'));
    console.log(
      `Event video ${input.length} input bytes; ${output.length} output bytes; ${duration}s; upload and encode ${uploadedMs} ms.`,
    );
    await f.events.changeStatus(e.id, 'published', f.admin.id);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.clock.install();
    await page.setViewportSize({ width: 1440, height: 900 });
    const videoRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/video.mp4'))
        videoRequests.push(request.url());
    });
    await go(page, '/');
    const video = dialog(page).locator('video');
    await expect(video).not.toHaveAttribute('src');
    expect(videoRequests).toHaveLength(0);
    await delay(page);
    await expect(dialog(page)).toBeVisible();
    await expect(video).toHaveAttribute('src', /video\.mp4$/);
    await expect.poll(() => videoRequests.length).toBeGreaterThan(0);
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState))
      .toBeGreaterThan(0);
    expect(
      await video.evaluate((el: HTMLVideoElement) => ({
        paused: el.paused,
        muted: el.muted,
        inline: el.playsInline,
        controls: el.controls,
      })),
    ).toEqual({ paused: true, muted: true, inline: true, controls: true });
    const src = (await video.getAttribute('src'))!;
    const media = await page.request.get(eventBase + src, {
      headers: { range: 'bytes=0-63' },
    });
    expect(media.status()).toBe(206);
    expect((await media.body()).length).toBe(64);
    expect(media.headers()['content-type']).toBe('video/mp4');
    await page.screenshot({
      path: info.outputPath('1440-video-dialog-reduced-motion.png'),
    });
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await go(page, '/');
    await delay(page);
    await expect(dialog(page)).toBeVisible();
    expect(await video.evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
      .toBeGreaterThan(0);
    await f.events.changeStatus(e.id, 'archived', f.admin.id);
    expect((await page.request.get(eventBase + src)).status()).toBe(404);
  } finally {
    await f.close();
  }
});
