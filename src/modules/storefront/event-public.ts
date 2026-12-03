import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppEnv } from '../../config/env.js';
import { orderedLocales, type LocaleCode } from '../../i18n/index.js';
import { t } from '../../i18n/translator.js';
import { mediaSlots, type MediaSlot } from './event-input.js';
import {
  eventDate,
  eventPath,
  popupCopy,
  stripCopy,
} from './event-presentation.js';
import { assetKey, type StorefrontEvents } from './events.js';

export const eventMediaPath = '/media/events';
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const storefrontPath =
  /^\/(?:id\/?|collections\/?|(?:category|product|events)\/[^/]+\/?|id\/(?:koleksi\/?|(?:kategori|produk|acara)\/[^/]+\/?)|(?:account|cart|id\/(?:akun|keranjang))(?:\/.*)?)?$/;
const campaignPath =
  /^\/(?:id\/?|collections\/?|(?:category|product)\/[^/]+\/?|id\/(?:koleksi\/?|(?:kategori|produk)\/[^/]+\/?))?$/;

export function sendEventAsset(
  reply: FastifyReply,
  root: string,
  slot: MediaSlot,
  key: string,
  variant: string,
) {
  if (!uuid.test(key)) return reply.callNotFound();
  if (slot === 'popup-video' && variant === 'video.mp4')
    return reply
      .type('video/mp4')
      .sendFile(key + '.mp4', root, { cacheControl: false });
  if (slot !== 'popup-video' && /^(card|detail)\.webp$/.test(variant))
    return reply
      .type('image/webp')
      .sendFile(key + '-' + variant, root, { cacheControl: false });
  return reply.callNotFound();
}

export function registerStorefrontEvents(
  app: FastifyInstance,
  events: StorefrontEvents,
  env: AppEnv,
) {
  app.addHook('preHandler', async (request, reply) => {
    const path = request.url.split('?')[0]!;
    if (
      !['GET', 'HEAD'].includes(request.method) ||
      request.is404 ||
      !storefrontPath.test(path)
    )
      return;
    if (!reply.hasHeader('Cache-Control'))
      reply.header('Cache-Control', 'no-cache');
    const event = await events.primary();
    if (!event) return;
    const locale = path === '/id' || path.startsWith('/id/') ? 'id' : 'en';
    const announcement = stripCopy(event, locale);
    const campaign =
      event.popupEnabled && campaignPath.test(path)
        ? await events.popup(event)
        : null;
    const slot =
      campaign?.popupMediaType === 'video' ? 'popup-video' : 'popup-image';
    const mediaKey =
      slot === 'popup-video'
        ? campaign?.popupVideoKey
        : campaign?.popupImage?.storageKey;
    reply.locals = {
      ...reply.locals,
      eventAnnouncement: announcement,
      eventCampaign: campaign && {
        ...popupCopy(campaign, locale),
        ...{
          date: announcement.date,
          venue: announcement.venue,
          href: announcement.href,
        },
        close: locale === 'id' ? 'Tutup' : 'Close',
        id: event.id,
        version: event.presentationVersion,
        until: event.displayUntil?.valueOf(),
        delay: campaign.popupDelaySeconds,
        frequency: campaign.popupFrequency,
        type: campaign.popupMediaType,
        mediaUrl:
          mediaKey && campaign.popupMediaType !== 'none'
            ? eventMediaPath +
              '/' +
              event.id +
              '/' +
              slot +
              '/' +
              mediaKey +
              '/' +
              (slot === 'popup-video' ? 'video.mp4' : 'card.webp')
            : null,
      },
    };
  });

  for (const locale of ['en', 'id'] as const satisfies readonly LocaleCode[]) {
    app.get<{ Params: { slug: string } }>(
      eventPath(locale, ':slug'),
      async (request, reply) => {
        const event = await events.detail(request.params.slug);
        const translate = (key: string) => t(locale, key);
        const htmlLang = locale === 'id' ? 'id-ID' : 'en';
        if (!event)
          return reply
            .code(404)
            .header('X-Robots-Tag', 'noindex, nofollow')
            .viewAsync('errors/error.ejs', {
              locale,
              htmlLang,
              t: translate,
              title: translate('error.notFound'),
              status: 404,
              message: translate('error.notFoundMessage'),
              noindex: true,
            });
        const paths = {
          en: eventPath('en', event.slug),
          id: eventPath('id', event.slug),
        };
        const url = (path: string) => new URL(path, env.appUrl).href;
        const imageUrl = event.image
          ? eventMediaPath +
            '/' +
            event.id +
            '/event-image/' +
            event.image.storageKey
          : null;
        const title = locale === 'id' ? event.titleId : event.titleEn;
        return reply.viewAsync('pages/event.ejs', {
          title: title + ' | LOKKA',
          eventTitle: title,
          locale,
          htmlLang,
          t: translate,
          description:
            locale === 'id' ? event.announcementId : event.announcementEn,
          eventDescription:
            locale === 'id' ? event.descriptionId : event.descriptionEn,
          canonical: url(paths[locale]),
          languagePaths: paths,
          alternateLinks: [
            ...orderedLocales.map(
              (loc) =>
                '<link rel="alternate" hreflang="' +
                loc.htmlLang +
                '" href="' +
                url(eventPath(loc.code === 'id' ? 'id' : 'en', event.slug)) +
                '" />',
            ),
            '<link rel="alternate" hreflang="x-default" href="' +
              url(paths.en) +
              '" />',
          ].join('\n'),
          date: eventDate(locale, event.startsAt, event.endsAt),
          event,
          imageUrl,
          imageAlt: locale === 'id' ? event.imageAltId : event.imageAltEn,
          directions:
            (locale === 'id' ? event.ctaLabelId : event.ctaLabelEn) ||
            (locale === 'id' ? 'Lihat lokasi' : 'Get directions'),
        });
      },
    );
  }
  app.get<{
    Params: { id: string; slot: MediaSlot; key: string; variant: string };
  }>(eventMediaPath + '/:id/:slot/:key/:variant', async (request, reply) => {
    const { id, slot, key, variant } = request.params;
    reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex');
    if (!uuid.test(id) || !uuid.test(key) || !mediaSlots.includes(slot))
      return reply.callNotFound();
    const asset = await events.publicAsset(id, slot);
    if (assetKey(asset) !== key) return reply.callNotFound();
    return sendEventAsset(reply, events.media.root, slot, key, variant);
  });
}
