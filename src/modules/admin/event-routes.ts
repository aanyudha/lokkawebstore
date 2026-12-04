import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { FormError, type Form } from '../catalog/validation.js';
import { hashToken, tokenMatches } from '../auth/service.js';
import {
  assetKey,
  storedEventAsset,
  type StorefrontEvents,
} from '../storefront/events.js';
import {
  eventAdminPath,
  eventFilters,
  jakartaInput,
  mediaSlots,
  type MediaSlot,
} from '../storefront/event-input.js';
import {
  EVENT_IMAGE_MAX_UPLOAD,
  EVENT_IMAGE_MAX_UPLOAD_MB,
  EVENT_VIDEO_MAX_DURATION_SECONDS,
  EVENT_VIDEO_MAX_UPLOAD,
  EVENT_VIDEO_MAX_UPLOAD_MB,
} from '../storefront/event-media.js';
import { sendEventAsset } from '../storefront/event-public.js';
import { eventDate, popupCopy } from '../storefront/event-presentation.js';
import { renderAdminError } from './presentation.js';

type Page = (
  request: FastifyRequest,
  reply: FastifyReply,
  name: string,
  data?: Record<string, unknown>,
) => Promise<unknown>;
type EventId = { id: string };
type EventSlot = EventId & { slot: MediaSlot };
const path = '/settings/events';

export function registerEventAdmin(
  app: FastifyInstance,
  events: StorefrontEvents,
  page: Page,
) {
  async function form(
    request: FastifyRequest,
    reply: FastifyReply,
    id?: string,
    error?: FormError,
    submitted?: Form,
    mediaSlot?: MediaSlot,
  ) {
    const event = id ? await events.get(id) : null;
    const source = request.query as { lang?: string };
    const locale = source.lang === 'id' ? 'id' : 'en';
    const slot =
      event?.popupMediaType === 'video' ? 'popup-video' : 'popup-image';
    const mediaUrl = (slot: MediaSlot) =>
      eventAdminPath + '/' + id + '/preview/' + slot;
    return page(request, reply, 'event-form', {
      url: eventAdminPath,
      event,
      values:
        submitted ??
        (event
          ? {
              ...event,
              startsAt: jakartaInput(event.startsAt),
              endsAt: jakartaInput(event.endsAt),
              displayFrom: jakartaInput(event.displayFrom),
              displayUntil: jakartaInput(event.displayUntil),
            }
          : {}),
      error,
      errorField: error?.field === 'media' ? mediaSlot : error?.field,
      mediaSlots,
      mediaUrl,
      imageMaxUploadMb: EVENT_IMAGE_MAX_UPLOAD_MB,
      videoMaxUploadMb: EVENT_VIDEO_MAX_UPLOAD_MB,
      videoMaxDurationSeconds: EVENT_VIDEO_MAX_DURATION_SECONDS,
      preview: event && {
        ...popupCopy(event, locale),
        date: eventDate(locale, event.startsAt, event.endsAt, true),
        venue: event.venueName,
        type: event.popupMediaType,
        mediaUrl:
          event.popupMediaType !== 'none' && storedEventAsset(event, slot)
            ? mediaUrl(slot)
            : null,
      },
    });
  }
  app.get(path, async (request, reply) => {
    try {
      return page(request, reply, 'events', {
        ...(await events.list(request.query as Form)),
        url: eventAdminPath,
        eventFilters,
        jakartaInput,
      });
    } catch (error) {
      if (!(error instanceof FormError)) throw error;
      return page(request, reply.code(422), 'events', {
        ...(await events.list({})),
        url: eventAdminPath,
        eventFilters,
        jakartaInput,
        error,
      });
    }
  });
  app.get(path + '/new', (request, reply) => form(request, reply));
  app.get<{ Params: EventId }>(path + '/:id/edit', (request, reply) =>
    form(request, reply, request.params.id),
  );

  const save = async (
    request: FastifyRequest,
    reply: FastifyReply,
    id?: string,
  ) => {
    const input = (request.body ?? {}) as Form;
    try {
      const row = await events.save(input, request.internalAdmin!.id, id);
      return reply.redirect(eventAdminPath + '/' + row.id + '/edit', 303);
    } catch (error) {
      if (!(error instanceof FormError)) throw error;
      return form(request, reply.code(422), id, error, input);
    }
  };
  app.post(path, (request, reply) => save(request, reply));
  app.post<{ Params: EventId }>(path + '/:id', (request, reply) =>
    save(request, reply, request.params.id),
  );
  for (const [action, status] of [
    ['publish', 'published'],
    ['archive', 'archived'],
  ] as const)
    app.post<{ Params: EventId }>(
      path + '/:id/' + action,
      async (request, reply) => {
        const { id } = request.params;
        try {
          await events.changeStatus(id, status, request.internalAdmin!.id);
          return reply.redirect(eventAdminPath + '/' + id + '/edit', 303);
        } catch (error) {
          if (!(error instanceof FormError)) throw error;
          // Publish still checks the saved event. Redisplay pending edits on failure.
          const input = (request.body ?? {}) as Form;
          const submitted =
            status === 'published' && Object.hasOwn(input, 'titleEn')
              ? input
              : undefined;
          return form(request, reply.code(422), id, error, submitted);
        }
      },
    );

  app.get<{ Params: EventSlot }>(
    path + '/:id/preview/:slot',
    async (request, reply) => {
      const { id, slot } = request.params;
      if (!mediaSlots.includes(slot)) return reply.callNotFound();
      const key = assetKey(storedEventAsset(await events.get(id), slot));
      if (!key) return reply.callNotFound();
      return sendEventAsset(
        reply,
        events.media.root,
        slot,
        key,
        slot === 'popup-video' ? 'video.mp4' : 'card.webp',
      );
    },
  );
  app.post<{ Params: EventSlot }>(
    path + '/:id/media/:slot/remove',
    async (request, reply) => {
      const { id, slot } = request.params;
      if (!mediaSlots.includes(slot)) return reply.callNotFound();
      try {
        await events.changeMedia(id, slot, null, request.internalAdmin!.id);
        return reply.redirect(eventAdminPath + '/' + id + '/edit', 303);
      } catch (error) {
        if (!(error instanceof FormError)) throw error;
        return form(request, reply.code(422), id, error);
      }
    },
  );
  app.post<{ Params: EventSlot }>(
    path + '/:id/media/:slot',
    {
      bodyLimit: EVENT_VIDEO_MAX_UPLOAD + 64 * 1024,
      config: { rateLimit: { max: 12, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { id, slot } = request.params;
      if (!mediaSlots.includes(slot)) return reply.callNotFound();
      const isVideo = slot === 'popup-video';
      const denied = () =>
        renderAdminError(
          reply,
          403,
          'CSRF token invalid.',
          request.internalAdmin,
          request.cookies.lokka_admin_csrf,
        );
      try {
        if (!request.isMultipart())
          throw new FormError('media', 'Use the media upload form.');
        let verified = false;
        let upload: Buffer | undefined;
        for await (const part of request.parts({
          limits: {
            files: 1,
            fields: 1,
            parts: 2,
            fileSize: isVideo ? EVENT_VIDEO_MAX_UPLOAD : EVENT_IMAGE_MAX_UPLOAD,
          },
        })) {
          if (!verified) {
            if (
              part.type !== 'field' ||
              part.fieldname !== 'csrf' ||
              !tokenMatches(
                part.value,
                hashToken(request.cookies.lokka_admin_csrf ?? ''),
              )
            )
              return denied();
            verified = true;
          } else if (part.type === 'file' && part.fieldname === 'media')
            upload = await part.toBuffer();
          else throw new FormError('media', 'Choose one media file.');
        }
        if (!verified) return denied();
        if (!upload?.length)
          throw new FormError('media', 'Choose a media file.');
        await events.changeMedia(id, slot, upload, request.internalAdmin!.id);
        return reply.redirect(eventAdminPath + '/' + id + '/edit', 303);
      } catch (error) {
        if (error instanceof FormError)
          return form(request, reply.code(422), id, error, undefined, slot);
        if (
          error instanceof Error &&
          String((error as { code?: string }).code).startsWith('FST_')
        )
          return form(
            request,
            reply.code(422),
            id,
            new FormError(
              'media',
              `Upload one valid ${isVideo ? 'MP4 up to ' + EVENT_VIDEO_MAX_UPLOAD_MB : 'image up to ' + EVENT_IMAGE_MAX_UPLOAD_MB} MB.`,
            ),
            undefined,
            slot,
          );
        throw error;
      }
    },
  );
}
