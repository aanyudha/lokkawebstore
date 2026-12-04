import { randomUUID } from 'node:crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  isNull,
  lt,
  lte,
  or,
} from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { storefrontEvents as e } from '../../db/schema/index.js';
import { FormError, id, choice, type Form } from '../catalog/validation.js';
import { listInput, pagination, searchPattern } from '../catalog/listing.js';
import {
  eventAdminPath,
  eventFilters,
  eventInput,
  type MediaSlot,
} from './event-input.js';
import type { createEventMedia, EventAsset } from './event-media.js';

export type StorefrontEvent = typeof e.$inferSelect;
export const eventSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
type Transaction = Parameters<Parameters<Database['db']['transaction']>[0]>[0];

function missing() {
  return Object.assign(new Error('Event not found.'), { statusCode: 404 });
}
function visible(at: Date) {
  return and(
    eq(e.status, 'published'),
    or(isNull(e.displayFrom), lte(e.displayFrom, at)),
    or(isNull(e.displayUntil), gte(e.displayUntil, at)),
  );
}
function validPublication(
  row: Omit<
    StorefrontEvent,
    | 'id'
    | 'createdBy'
    | 'createdAt'
    | 'updatedBy'
    | 'updatedAt'
    | 'status'
    | 'publishedAt'
    | 'presentationVersion'
  >,
) {
  for (const [field, label] of [
    ['titleEn', 'English title'],
    ['titleId', 'Indonesian title'],
    ['announcementEn', 'English announcement'],
    ['announcementId', 'Indonesian announcement'],
    ['descriptionEn', 'English description'],
    ['descriptionId', 'Indonesian description'],
  ] as const) {
    if (!row[field])
      throw new FormError(field, `Enter the ${label} before publishing.`);
  }
  if (!row.popupEnabled) return;
  for (const [field, label] of [
    ['popupHeadlineEn', 'English'],
    ['popupHeadlineId', 'Indonesian'],
  ] as const) {
    if (!row[field])
      throw new FormError(
        field,
        `Enter the ${label} campaign headline before publishing.`,
      );
  }
  if (row.popupMediaType === 'image' && !row.popupImage)
    throw new FormError(
      'popup-image',
      'Upload the selected campaign image before publishing.',
    );
  if (row.popupMediaType === 'video' && !row.popupVideoKey)
    throw new FormError(
      'popup-video',
      'Upload the selected campaign video before publishing.',
    );
}
const stripFields = {
  id: e.id,
  slug: e.slug,
  announcementEn: e.announcementEn,
  announcementId: e.announcementId,
  venueName: e.venueName,
  startsAt: e.startsAt,
  endsAt: e.endsAt,
  popupEnabled: e.popupEnabled,
  presentationVersion: e.presentationVersion,
  displayUntil: e.displayUntil,
};
const popupFields = {
  popupHeadlineEn: e.popupHeadlineEn,
  popupHeadlineId: e.popupHeadlineId,
  popupBodyEn: e.popupBodyEn,
  popupBodyId: e.popupBodyId,
  popupCtaLabelEn: e.popupCtaLabelEn,
  popupCtaLabelId: e.popupCtaLabelId,
  popupMediaType: e.popupMediaType,
  popupImage: e.popupImage,
  popupVideoKey: e.popupVideoKey,
  popupDelaySeconds: e.popupDelaySeconds,
  popupFrequency: e.popupFrequency,
};
const listFields = {
  id: e.id,
  slug: e.slug,
  status: e.status,
  titleEn: e.titleEn,
  titleId: e.titleId,
  venueName: e.venueName,
  startsAt: e.startsAt,
  endsAt: e.endsAt,
  displayFrom: e.displayFrom,
  displayUntil: e.displayUntil,
  displayPriority: e.displayPriority,
  updatedAt: e.updatedAt,
};
export type StripEvent = {
  [K in keyof typeof stripFields]: StorefrontEvent[K];
};
export type PopupEvent = {
  [K in keyof typeof popupFields]: StorefrontEvent[K];
};

export function storedEventAsset(
  row: Pick<StorefrontEvent, 'image' | 'popupImage' | 'popupVideoKey'>,
  slot: MediaSlot,
): EventAsset | null {
  if (slot === 'popup-video')
    return row.popupVideoKey ? { video: row.popupVideoKey } : null;
  const image = slot === 'event-image' ? row.image : row.popupImage;
  return image ? { image } : null;
}
export function assetKey(asset: EventAsset | null) {
  return asset && ('image' in asset ? asset.image.storageKey : asset.video);
}

export function createStorefrontEvents(
  db: Database['db'],
  media: ReturnType<typeof createEventMedia>,
  now = () => new Date(),
) {
  async function get(eventId: unknown) {
    const [row] = await db
      .select()
      .from(e)
      .where(eq(e.id, id(eventId)))
      .limit(1);
    if (!row) throw missing();
    return row;
  }
  async function locked(tx: Transaction, eventId: string) {
    const [row] = await tx
      .select()
      .from(e)
      .where(eq(e.id, eventId))
      .for('update');
    if (!row) throw missing();
    return row;
  }
  function stamp(admin: string) {
    return {
      updatedBy: admin,
      updatedAt: now(),
      presentationVersion: randomUUID(),
    };
  }
  return {
    get,
    media,
    async primary() {
      const [row] = await db
        .select(stripFields)
        .from(e)
        .where(visible(now()))
        .orderBy(desc(e.displayPriority), desc(e.publishedAt), asc(e.id))
        .limit(1);
      return row ?? null;
    },
    async popup(event: StripEvent) {
      const [row] = await db
        .select(popupFields)
        .from(e)
        .where(
          and(
            eq(e.id, event.id),
            eq(e.presentationVersion, event.presentationVersion),
            visible(now()),
          ),
        )
        .limit(1);
      return row ?? null;
    },
    async detail(slug: string) {
      if (!eventSlugPattern.test(slug)) return null;
      const [row] = await db
        .select()
        .from(e)
        .where(and(eq(e.slug, slug), visible(now())))
        .limit(1);
      return row ?? null;
    },
    async publicAsset(eventId: string, slot: MediaSlot) {
      const [row] = await db
        .select({
          image: e.image,
          popupImage: e.popupImage,
          popupVideoKey: e.popupVideoKey,
          popupEnabled: e.popupEnabled,
          popupMediaType: e.popupMediaType,
        })
        .from(e)
        .where(and(eq(e.id, eventId), visible(now())))
        .limit(1);
      if (
        !row ||
        (slot !== 'event-image' &&
          (!row.popupEnabled || slot !== 'popup-' + row.popupMediaType))
      )
        return null;
      return storedEventAsset(row, slot);
    },
    async list(query: Form) {
      const input = listInput(query);
      const filter = choice(
        { filter: 'all', ...query },
        'filter',
        eventFilters,
      );
      const at = now();
      const status =
        filter === 'all'
          ? undefined
          : filter === 'visible'
            ? visible(at)
            : filter === 'scheduled'
              ? and(eq(e.status, 'published'), gt(e.displayFrom, at))
              : filter === 'expired'
                ? and(eq(e.status, 'published'), lt(e.displayUntil, at))
                : eq(e.status, filter);
      const pattern = searchPattern(input.q);
      if (input.q.includes('\0'))
        throw new FormError('q', 'Enter valid search text.');
      const where = and(
        status,
        input.q
          ? or(
              ilike(e.titleEn, pattern),
              ilike(e.titleId, pattern),
              ilike(e.venueName, pattern),
              ilike(e.slug, pattern),
            )
          : undefined,
      );
      return db.transaction(
        async (tx) => {
          const [total] = await tx.select({ n: count() }).from(e).where(where);
          const rows = await tx
            .select(listFields)
            .from(e)
            .where(where)
            .orderBy(desc(e.updatedAt), asc(e.id))
            .limit(input.limit)
            .offset(input.offset);
          return {
            rows,
            filter,
            listing: pagination(total!.n, input, eventAdminPath, { filter }),
          };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    },
    async save(form: Form, admin: string, rawId?: string) {
      const input = eventInput(form);
      try {
        if (!rawId) {
          const [row] = await db
            .insert(e)
            .values({ ...input, ...stamp(admin), createdBy: admin })
            .onConflictDoNothing({ target: e.slug })
            .returning();
          if (!row)
            throw new FormError('slug', 'That event slug is already in use.');
          return row;
        }
        const eventId = id(rawId);
        return await db.transaction(async (tx) => {
          const row = await locked(tx, eventId);
          if (row.status === 'published')
            validPublication({ ...row, ...input });
          const [saved] = await tx
            .update(e)
            .set({ ...input, ...stamp(admin) })
            .where(eq(e.id, eventId))
            .returning();
          return saved!;
        });
      } catch (error) {
        if (
          error instanceof Error &&
          (error.cause as { code?: string } | undefined)?.code === '23505'
        )
          throw new FormError('slug', 'That event slug is already in use.');
        throw error;
      }
    },
    async changeStatus(
      eventId: string,
      status: 'published' | 'archived',
      admin: string,
    ) {
      return db.transaction(async (tx) => {
        const row = await locked(tx, id(eventId));
        if (row.status === status) return;
        if (status === 'published') validPublication(row);
        await tx
          .update(e)
          .set({
            status,
            ...stamp(admin),
            ...(status === 'published' ? { publishedAt: now() } : {}),
          })
          .where(eq(e.id, row.id));
      });
    },
    async changeMedia(
      rawId: string,
      slot: MediaSlot,
      input: Buffer | null,
      admin: string,
    ) {
      const eventId = id(rawId);
      await get(eventId);
      const asset = input
        ? await (slot === 'popup-video'
            ? media.saveVideo(input)
            : media.saveImage(input))
        : null;
      const image = asset && 'image' in asset ? asset.image : null;
      const patch =
        slot === 'event-image'
          ? { image }
          : slot === 'popup-image'
            ? { popupImage: image }
            : { popupVideoKey: asset && 'video' in asset ? asset.video : null };
      let old: EventAsset | null;
      try {
        old = await db.transaction(async (tx) => {
          const row = await locked(tx, eventId);
          if (row.status === 'published')
            validPublication({ ...row, ...patch });
          await tx
            .update(e)
            .set({ ...patch, ...stamp(admin) })
            .where(eq(e.id, eventId));
          return storedEventAsset(row, slot);
        });
      } catch (error) {
        if (asset) await media.remove(asset);
        throw error;
      }
      if (old) await media.remove(old);
    },
  };
}
export type StorefrontEvents = ReturnType<typeof createStorefrontEvents>;
