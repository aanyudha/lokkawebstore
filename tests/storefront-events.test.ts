import { afterAll, beforeAll, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { storefrontEvents } from '../src/db/schema/index.js';
import { createStorefrontEvents } from '../src/modules/storefront/events.js';
import { eventInput } from '../src/modules/storefront/event-input.js';
import {
  EVENT_IMAGE_MAX_UPLOAD,
  EVENT_VIDEO_MAX_UPLOAD,
  EVENT_VIDEO_MAX_DURATION_SECONDS,
} from '../src/modules/storefront/event-media.js';
import {
  eventBase,
  eventFixture,
  eventForm,
  eventPassword,
} from './helpers/event-fixture.js';

let f: Awaited<ReturnType<typeof eventFixture>>;
let cookie: string;
let csrf: string;
const admin = '/admin/settings/events';
const detail = '/events/' + eventForm.slug;

beforeAll(async () => {
  f = await eventFixture();
  const get = await f.app.inject('/admin/login');
  const loginCsrf = get.cookies.find(
    ({ name }) => name === 'lokka_login_csrf',
  )!.value;
  const login = await f.app.inject({
    method: 'POST',
    url: '/admin/login',
    headers: { origin: eventBase },
    cookies: { lokka_login_csrf: loginCsrf },
    payload: { csrf: loginCsrf, email: f.admin.email, password: eventPassword },
  });
  expect(login.statusCode).toBe(303);
  csrf = login.cookies.find(({ name }) => name === 'lokka_admin_csrf')!.value;
  cookie = login.cookies
    .filter(({ value }) => value)
    .map(({ name, value }) => name + '=' + value)
    .join('; ');
}, 30000);
afterAll(async () => {
  await f?.close();
});

function post(
  url: string,
  payload: Record<string, string>,
  origin = eventBase,
) {
  return f.app.inject({
    method: 'POST',
    url,
    headers: { cookie, origin },
    payload,
  });
}

test('Bilingual event publication and archiving use authenticated, origin- and CSRF-protected admin routes', async () => {
  expect((await f.app.inject(admin)).statusCode).toBe(303);
  expect((await post(admin, eventForm)).statusCode).toBe(403);
  expect(
    (await post(admin, { ...eventForm, csrf }, 'https://other.example.test'))
      .statusCode,
  ).toBe(403);
  for (const mapsUrl of [
    'http://maps.example.test',
    'javascript:alert(1)',
    'https://name:secret@maps.example.test',
  ])
    expect(
      (await post(admin, { ...eventForm, csrf, mapsUrl })).statusCode,
    ).toBe(422);
  expect(
    (await post(admin, { ...eventForm, csrf, announcementId: 'A'.repeat(141) }))
      .statusCode,
  ).toBe(422);
  expect(
    (await post(admin, { ...eventForm, csrf, startsAt: '2026-02-30T09:00' }))
      .statusCode,
  ).toBe(422);

  const created = await post(admin, { ...eventForm, csrf, descriptionId: '' });
  expect(created.statusCode).toBe(303);
  const edit = created.headers.location!;
  const id = edit.split('/').at(-2)!;
  const record = admin + '/' + id;
  expect(
    (await f.app.inject({ url: edit, headers: { cookie } })).body,
  ).toContain('Campaign preview');
  expect((await f.app.inject(detail)).statusCode).toBe(404);
  expect((await post(record + '/publish', { csrf })).statusCode).toBe(422);
  expect((await post(record, { ...eventForm, csrf })).statusCode).toBe(303);

  const image = await sharp({
    create: { width: 200, height: 120, channels: 3, background: '#9c6955' },
  })
    .png()
    .toBuffer();
  function multipart(fields: { csrf?: string; mime: string; asset: Buffer }) {
    return Buffer.concat([
      Buffer.from(
        fields.csrf
          ? '--event-fixture\r\nContent-Disposition: form-data; name="csrf"\r\n\r\n' +
              fields.csrf +
              '\r\n'
          : '',
      ),
      Buffer.from(
        '--event-fixture\r\nContent-Disposition: form-data; name="media"; filename="fixture.png"\r\nContent-Type: ' +
          fields.mime +
          '\r\n\r\n',
      ),
      fields.asset,
      Buffer.from('\r\n--event-fixture--\r\n'),
    ]);
  }
  const upload = (
    fields: Parameters<typeof multipart>[0],
    slot = 'event-image',
  ) =>
    f.app.inject({
      method: 'POST',
      url: record + '/media/' + slot,
      headers: {
        cookie,
        origin: eventBase,
        'content-type': 'multipart/form-data; boundary=event-fixture',
      },
      payload: multipart(fields),
    });
  const aboveImageLimit = Buffer.alloc(EVENT_IMAGE_MAX_UPLOAD + 1);
  aboveImageLimit.write('ftyp', 4);
  const imageTooLarge = await upload({
    csrf,
    mime: 'image/png',
    asset: aboveImageLimit,
  });
  expect(imageTooLarge.statusCode).toBe(422);
  expect(imageTooLarge.body).toContain('Upload one valid image up to 10 MB.');
  const videoBelowLimit = await upload(
    { csrf, mime: 'video/mp4', asset: aboveImageLimit },
    'popup-video',
  );
  expect(videoBelowLimit.statusCode).toBe(422);
  expect(videoBelowLimit.body).toContain(
    `Choose a readable MP4 up to ${EVENT_VIDEO_MAX_DURATION_SECONDS} seconds`,
  );
  const videoTooLarge = await upload(
    {
      csrf,
      mime: 'video/mp4',
      asset: Buffer.alloc(EVENT_VIDEO_MAX_UPLOAD + 1),
    },
    'popup-video',
  );
  expect(videoTooLarge.statusCode).toBe(422);
  expect(videoTooLarge.body).toContain('Upload one valid MP4 up to 50 MB.');
  expect((await upload({ mime: 'image/png', asset: image })).statusCode).toBe(
    403,
  );
  expect(
    (await upload({ csrf, mime: 'image/png', asset: Buffer.from('<svg />') }))
      .statusCode,
  ).toBe(422);
  expect(
    (await upload({ csrf, mime: 'image/png', asset: image })).statusCode,
  ).toBe(303);
  const saved = await f.events.get(id);
  const media =
    '/media/events/' + id + '/event-image/' + saved.image!.storageKey;
  expect((await f.app.inject(media + '/card.webp')).statusCode).toBe(404);
  expect(
    (
      await f.app.inject({
        url: record + '/preview/event-image',
        headers: { cookie },
      })
    ).headers['content-type'],
  ).toBe('image/webp');
  expect((await post(record + '/publish', { csrf })).statusCode).toBe(303);
  for (const [path, label] of [
    ['/', eventForm.announcementEn],
    ['/id', eventForm.announcementId],
  ]) {
    const response = await f.app.inject(path!);
    expect(response.body).toContain(label);
    expect(response.body).not.toContain('data-event-campaign');
  }
  const en = await f.app.inject(detail);
  expect(en.body).toContain(
    'Discover the new collection in person. &lt;editorial note&gt;',
  );
  expect(en.body).toContain('href="' + eventForm.mapsUrl + '"');
  expect(en.body).toContain(
    'rel="canonical" href="' + eventBase + detail + '"',
  );
  expect(en.body).toContain(
    'hreflang="id-ID" href="' + eventBase + '/id/acara/' + eventForm.slug + '"',
  );
  expect((await f.app.inject('/id/acara/' + eventForm.slug)).body).toContain(
    eventForm.descriptionId,
  );
  expect((await f.app.inject(media + '/card.webp')).statusCode).toBe(200);
  expect((await f.app.inject(media + '/source.png')).statusCode).toBe(404);
  expect(
    (
      await f.app.inject({
        url: admin + '?q=Pakuwon&filter=visible',
        headers: { cookie },
      })
    ).body,
  ).toContain(eventForm.titleEn);
  expect((await post(record + '/archive', { csrf })).statusCode).toBe(303);
  const archived = await f.app.inject(detail);
  expect(archived.statusCode).toBe(404);
  expect(archived.body).toContain('noindex');
  expect((await f.app.inject(media + '/card.webp')).statusCode).toBe(404);
  expect((await f.app.inject('/')).body).not.toContain(
    eventForm.announcementEn,
  );
});

test('publication uses first missing saved field and unknown field errors stay in the summary', async () => {
  const fallback = await post(admin, {
    ...eventForm,
    csrf,
    'unmapped-field': '\0',
  });
  expect(fallback.statusCode).toBe(422);
  expect(fallback.body).toContain('Remove invalid characters.');
  expect(fallback.body).not.toContain('data-event-error-link');
  expect(fallback.body).not.toContain('aria-invalid="true"');

  const draft = await f.events.save(
    {
      ...eventForm,
      slug: 'first-missing-saved',
      titleId: '',
      announcementEn: '',
      descriptionEn: '',
    },
    f.admin.id,
  );
  const failed = await post(admin + '/' + draft.id + '/publish', {
    ...eventForm,
    csrf,
  });
  expect(failed.statusCode).toBe(422);
  expect(failed.body).toContain(
    'Enter the Indonesian title before publishing.',
  );
  expect(failed.body).toContain('href="#event-titleId"');
  expect((await f.events.get(draft.id)).titleId).toBe('');
});

test('WIB display boundaries, deterministic priority and version updates use the database clock input', async () => {
  let now = new Date('2026-12-05T02:59:59Z');
  const service = createStorefrontEvents(f.db, f.media, () => new Date(now));
  const common = {
    ...eventForm,
    displayFrom: '2026-12-05T10:00',
    displayUntil: '2026-12-08T10:00',
    popupEnabled: 'on',
    popupHeadlineEn: 'English campaign',
    popupHeadlineId: 'Kampanye Indonesia',
  };
  const older = await service.save(
    { ...common, slug: 'older', displayPriority: '5' },
    f.admin.id,
  );
  const newer = await service.save(
    { ...common, slug: 'newer', displayPriority: '5' },
    f.admin.id,
  );
  const higher = await service.save(
    { ...common, slug: 'higher', displayPriority: '6' },
    f.admin.id,
  );
  await service.changeStatus(older.id, 'published', f.admin.id);
  now = new Date('2026-12-05T02:59:59.500Z');
  await service.changeStatus(newer.id, 'published', f.admin.id);
  expect(await service.primary()).toBeNull();
  expect(await service.detail('newer')).toBeNull();
  expect(
    (await service.list({ filter: 'scheduled' })).rows.map(({ slug }) => slug),
  ).toEqual(['newer', 'older']);
  now = new Date('2026-12-05T03:00:00Z');
  expect((await service.primary())?.slug).toBe('newer');
  expect((await service.detail('newer'))?.startsAt.toISOString()).toBe(
    '2026-12-12T03:00:00.000Z',
  );
  await f.db
    .update(storefrontEvents)
    .set({ publishedAt: new Date('2026-12-05T02:00:00Z') })
    .where(eq(storefrontEvents.id, older.id));
  await f.db
    .update(storefrontEvents)
    .set({ publishedAt: new Date('2026-12-05T02:00:00Z') })
    .where(eq(storefrontEvents.id, newer.id));
  expect((await service.primary())?.id).toBe([older.id, newer.id].sort()[0]);
  await service.changeStatus(higher.id, 'published', f.admin.id);
  const primary = (await service.primary())!;
  expect(primary.slug).toBe('higher');
  expect((await service.popup(primary))?.popupHeadlineId).toBe(
    'Kampanye Indonesia',
  );
  await service.save(
    {
      ...common,
      slug: 'higher',
      displayPriority: '6',
      popupHeadlineEn: 'Revised headline',
    },
    f.admin.id,
    higher.id,
  );
  expect(await service.popup(primary)).toBeNull();
  expect((await service.primary())?.presentationVersion).not.toBe(
    primary.presentationVersion,
  );
  now = new Date('2026-12-08T03:00:00Z');
  expect((await service.primary())?.slug).toBe('higher');
  now = new Date('2026-12-08T03:00:00.001Z');
  expect(await service.primary()).toBeNull();
  expect(await service.detail('higher')).toBeNull();
  expect((await service.list({ filter: 'expired' })).rows).toHaveLength(3);
  expect(() => eventInput({ ...common, endsAt: '2026-12-11T10:00' })).toThrow(
    'event end',
  );
});
