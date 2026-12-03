import type { LocaleCode } from '../../i18n/index.js';
import type { PopupEvent, StripEvent } from './events.js';

export function eventPath(locale: LocaleCode, slug: string) {
  return (locale === 'id' ? '/id/acara/' : '/events/') + slug;
}

export function eventDate(
  locale: LocaleCode,
  starts: Date,
  ends: Date,
  compact = false,
): string {
  const date = new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-GB', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: compact ? 'short' : 'long',
    ...(compact ? {} : { year: 'numeric' }),
  });
  const year = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
  });
  return compact && year.format(starts) !== year.format(ends)
    ? eventDate(locale, starts, ends)
    : date.formatRange(starts, ends);
}

export function popupCopy(event: PopupEvent, locale: LocaleCode) {
  return {
    headline: locale === 'id' ? event.popupHeadlineId : event.popupHeadlineEn,
    body: locale === 'id' ? event.popupBodyId : event.popupBodyEn,
    cta:
      (locale === 'id' ? event.popupCtaLabelId : event.popupCtaLabelEn) ||
      (locale === 'id' ? 'Lihat acara' : 'View event'),
  };
}

export function stripCopy(event: StripEvent, locale: LocaleCode) {
  return {
    text: locale === 'id' ? event.announcementId : event.announcementEn,
    date: eventDate(locale, event.startsAt, event.endsAt, true),
    venue: event.venueName,
    href: eventPath(locale, event.slug),
    cta: locale === 'id' ? 'Lihat acara' : 'View event',
    label: locale === 'id' ? 'Pengumuman acara' : 'Event announcement',
  };
}
