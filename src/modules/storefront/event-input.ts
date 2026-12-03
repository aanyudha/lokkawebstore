import {
  choice,
  FormError,
  slug,
  textField,
  type Form,
} from '../catalog/validation.js';

export const eventAdminPath = '/admin/settings/events';
export const eventStatuses = ['draft', 'published', 'archived'] as const;
export const eventFilters = [
  'all',
  ...eventStatuses,
  'visible',
  'scheduled',
  'expired',
] as const;
export const popupTypes = ['none', 'image', 'video'] as const;
export const popupFrequencies = ['session', 'day', 'always'] as const;
export const mediaSlots = [
  'event-image',
  'popup-image',
  'popup-video',
] as const;
export type MediaSlot = (typeof mediaSlots)[number];

function dateField(form: Form, field: string, required?: boolean) {
  const value = textField(form, field, 16, required);
  if (!value) return null;
  const utc = new Date(value + 'Z');
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ||
    !Number.isFinite(utc.valueOf()) ||
    utc.toISOString().slice(0, 16) !== value ||
    value < '2000-01-01T00:00' ||
    value > '2099-12-31T23:59'
  )
    throw new FormError(
      field,
      'Enter a valid date and time in WIB (2000–2099).',
    );
  return new Date(utc.valueOf() - 7 * 60 * 60 * 1000);
}

export function jakartaInput(value: Date | null) {
  return value
    ? new Date(value.valueOf() + 7 * 60 * 60 * 1000).toISOString().slice(0, 16)
    : '';
}

function whole(
  form: Form,
  field: string,
  fallback: string,
  min: number,
  max: number,
) {
  const raw = textField(form, field, 8) || fallback;
  const value = Number(raw);
  if (!/^-?\d+$/.test(raw) || value < min || value > max)
    throw new FormError(
      field,
      'Enter a whole number from ' + min + ' to ' + max + '.',
    );
  return value;
}

function directions(form: Form) {
  const value = textField(form, 'mapsUrl', 2048);
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      !/^https:\/\//i.test(value) ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      // eslint-disable-next-line no-control-regex -- URL parsing can strip controls before validation.
      /[\s\\\u0000-\u001f\u007f]/.test(value)
    )
      throw new Error();
    return url.href;
  } catch {
    throw new FormError(
      'mapsUrl',
      'Enter an HTTPS directions link without embedded credentials.',
    );
  }
}

export function eventInput(form: Form) {
  for (const [field, value] of Object.entries(form)) {
    if (typeof value === 'string' && value.includes('\0'))
      throw new FormError(field, 'Remove invalid characters.');
  }
  const titleEn = textField(form, 'titleEn', 120);
  const titleId = textField(form, 'titleId', 120);
  const startsAt = dateField(form, 'startsAt', true)!;
  const endsAt = dateField(form, 'endsAt', true)!;
  const displayFrom = dateField(form, 'displayFrom');
  const displayUntil = dateField(form, 'displayUntil');
  if (endsAt < startsAt)
    throw new FormError(
      'endsAt',
      'The event end must be on or after the start.',
    );
  if (displayFrom && displayUntil && displayUntil < displayFrom)
    throw new FormError(
      'displayUntil',
      'The announcement end must be on or after its start.',
    );
  const optional = (name: string, max: number) =>
    textField(form, name, max) || null;
  return {
    slug: slug(form, titleEn || titleId),
    titleEn,
    titleId,
    announcementEn: textField(form, 'announcementEn', 140),
    announcementId: textField(form, 'announcementId', 140),
    descriptionEn: textField(form, 'descriptionEn', 5000),
    descriptionId: textField(form, 'descriptionId', 5000),
    venueName: textField(form, 'venueName', 100, true),
    venueDetail: optional('venueDetail', 160),
    openingHours: optional('openingHours', 100),
    booth: optional('booth', 80),
    mapsUrl: directions(form),
    ctaLabelEn: optional('ctaLabelEn', 40),
    ctaLabelId: optional('ctaLabelId', 40),
    startsAt,
    endsAt,
    displayFrom,
    displayUntil,
    displayPriority: whole(form, 'displayPriority', '0', -10000, 10000),
    imageAltEn: optional('imageAltEn', 250),
    imageAltId: optional('imageAltId', 250),
    popupEnabled: form.popupEnabled === 'on',
    popupMediaType: choice(
      { popupMediaType: 'none', ...form },
      'popupMediaType',
      popupTypes,
    ),
    popupFrequency: choice(
      { popupFrequency: 'day', ...form },
      'popupFrequency',
      popupFrequencies,
    ),
    popupDelaySeconds: whole(form, 'popupDelaySeconds', '3', 3, 30),
    popupHeadlineEn: optional('popupHeadlineEn', 100),
    popupHeadlineId: optional('popupHeadlineId', 100),
    popupBodyEn: optional('popupBodyEn', 360),
    popupBodyId: optional('popupBodyId', 360),
    popupCtaLabelEn: optional('popupCtaLabelEn', 40),
    popupCtaLabelId: optional('popupCtaLabelId', 40),
  };
}
