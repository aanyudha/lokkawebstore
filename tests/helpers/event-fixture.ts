import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { buildApp } from '../../src/app.js';
import { readEnv } from '../../src/config/env.js';
import { createEventMedia } from '../../src/modules/storefront/event-media.js';
import { createStorefrontEvents } from '../../src/modules/storefront/events.js';
import { accountingFixture } from './accounting-fixture.js';

export const eventPassword = 'temporary-accounting-password';
export const eventBase = 'http://127.0.0.1:3076';
export const eventForm = {
  slug: 'pakuwon-mall-jogja',
  titleEn: 'LOKKA at Pakuwon Mall Jogja',
  titleId: 'LOKKA di Pakuwon Mall Jogja',
  announcementEn: 'Meet LOKKA at Pakuwon Mall Jogja',
  announcementId: 'Temui LOKKA di Pakuwon Mall Jogja',
  descriptionEn: 'Discover the new collection in person. <editorial note>',
  descriptionId: 'Temukan koleksi terbaru secara langsung.',
  venueName: 'Pakuwon Mall Jogja',
  venueDetail: 'Ground Floor Atrium',
  openingHours: '10:00–22:00 WIB',
  booth: 'A12',
  startsAt: '2026-12-12T10:00',
  endsAt: '2026-12-18T22:00',
  mapsUrl: 'https://maps.example.test/directions',
};

export async function eventFixture() {
  const fixture = await accountingFixture();
  const root = 'storage/tests/events-' + randomUUID();
  const media = createEventMedia(root + '/events', () => {
    throw new Error('Fixture media cleanup failed.');
  });
  try {
    const app = await buildApp(
      readEnv({
        ...process.env,
        DATABASE_URL: fixture.url,
        NODE_ENV: 'test',
        APP_RUNTIME: 'fastify',
        APP_URL: eventBase,
        CATALOG_STORAGE_ROOT: root,
        PAYMENT_PROVIDER: 'disabled',
      }),
      {
        database: { ...fixture.database, close: async () => {} },
        logger: false,
      },
    );
    return {
      ...fixture,
      app,
      media,
      events: createStorefrontEvents(fixture.db, media),
      async close() {
        try {
          await app.close();
        } finally {
          await fixture.cleanup();
          await rm(root, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await fixture.cleanup();
    throw error;
  }
}
