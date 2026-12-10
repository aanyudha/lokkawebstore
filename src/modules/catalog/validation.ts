export class FormError extends Error {
  statusCode = 422;
  constructor(
    public field: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
export type Form = Record<string, unknown>;
export function textField(
  form: Form,
  field: string,
  max = 200,
  required = false,
): string {
  const value = form[field];
  if (value !== undefined && typeof value !== 'string')
    throw new FormError(field, 'Nilai tidak valid.');
  const result = (value as string | undefined)?.trim() ?? '';
  if ((required && !result) || result.length > max)
    throw new FormError(
      field,
      `Isi ${field} dengan benar (maksimum ${max} karakter).`,
    );
  return result;
}
export function id(value: unknown, field = 'id'): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new FormError(field, 'ID tidak valid.');
  return value;
}
export function integer(form: Form, field: string, min = 0): number {
  const value = textField(form, field, 10, true);
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > 2147483647)
    throw new FormError(field, `Harus bilangan bulat minimal ${min}.`);
  return Number(value);
}
export function choice<T extends string>(
  form: Form,
  field: string,
  choices: readonly T[],
): T {
  const value = textField(form, field);
  if (!choices.includes(value as T))
    throw new FormError(field, 'Pilihan tidak valid.');
  return value as T;
}
export function slug(form: Form, name: string): string {
  const value =
    textField(form, 'slug', 150) ||
    name
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) || value.length > 150)
    throw new FormError(
      'slug',
      'Gunakan huruf kecil, angka, dan tanda hubung.',
    );
  return value;
}
export function money(
  form: Form,
  field: string,
  optional = false,
): bigint | null {
  const value = textField(form, field, 19, !optional);
  if (!value && optional) return null;
  if (!/^[1-9]\d*$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new FormError(field, 'Masukkan Rupiah bulat lebih dari nol.');
  return BigInt(value);
}
export function formatIdr(value: bigint, locale = 'id') {
  return `Rp${new Intl.NumberFormat(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 0 }).format(value)}`;
}
export function stockInput(form: Form, previousKnown = true) {
  const stockKnown =
    form.stockKnown === undefined
      ? previousKnown
      : choice(form, 'stockKnown', ['true', 'false']) === 'true';
  if (!stockKnown) {
    if (
      form.stockQuantity !== undefined &&
      form.stockQuantity !== '' &&
      form.stockQuantity !== '0'
    )
      throw new FormError(
        'stockQuantity',
        'Unspecified stock must be blank. Choose Known quantity to enter a count.',
      );
    return { stockKnown: false, stockQuantity: 0 };
  }
  return { stockKnown: true, stockQuantity: integer(form, 'stockQuantity') };
}
function optionalWeight(form: Form) {
  const raw =
    form.weightGrams === null ? '' : textField(form, 'weightGrams', 10);
  return raw ? integer({ weightGrams: raw }, 'weightGrams', 0) : 0;
}
export function variantInput(form: Form, previousKnown = true) {
  const status = choice(form, 'status', ['active', 'inactive']);
  const price =
    status === 'inactive' && (!form.price || form.price === '0')
      ? 0n
      : money(form, 'price')!;
  const compareAtPrice = money(form, 'compareAtPrice', true);
  if (compareAtPrice !== null && compareAtPrice <= price)
    throw new FormError(
      'compareAtPrice',
      'Compare-at price must be greater than selling price.',
    );
  const sku = textField(form, 'sku', 80, true);
  if (!/^[A-Za-z0-9._-]+$/.test(sku))
    throw new FormError(
      'sku',
      'SKU hanya huruf, angka, titik, garis bawah dan tanda hubung.',
    );
  return {
    name: textField(form, 'name', 150, true),
    sku,
    price,
    compareAtPrice,
    weightGrams: optionalWeight(form),
    ...stockInput(form, previousKnown),
    ...(form.unit === undefined
      ? {}
      : { unit: textField(form, 'unit', 30) || null }),
    sortOrder: integer({ sortOrder: '0', ...form }, 'sortOrder'),
    status,
  };
}
export function databaseError(error: unknown, generatedSlug?: string): never {
  let current = error;
  for (let i = 0; i < 3 && current instanceof Error; i++) {
    if ('code' in current && current.code === '23505') {
      const table = 'table' in current ? current.table : undefined;
      const constraint =
        'constraint' in current ? current.constraint : undefined;
      const cause = { cause: error };
      // PostgreSQL reports these table and constraint names for the migrated schema.
      if (table === 'products' && constraint === 'products_slug_unique')
        throw new FormError(
          'slug',
          generatedSlug
            ? `Slug '${generatedSlug}' sudah digunakan. Gunakan slug lain.`
            : 'Slug ini sudah digunakan. Gunakan slug lain.',
          cause,
        );
      if (
        (table === 'product_translations' &&
          constraint === 'product_translations_locale_slug_idx') ||
        (table === 'category_translations' &&
          constraint === 'category_translations_locale_slug_idx')
      )
        throw new FormError(
          'slug',
          generatedSlug
            ? `Slug '${generatedSlug}' sudah digunakan pada salah satu bahasa. Gunakan slug lain.`
            : 'Slug ini sudah digunakan pada salah satu bahasa. Gunakan slug lain.',
          cause,
        );
      if (
        table === 'product_variants' &&
        constraint === 'product_variants_sku_unique'
      )
        throw new FormError(
          'sku',
          'SKU ini sudah digunakan. Gunakan SKU lain.',
          cause,
        );
      if (table === 'categories' && constraint === 'categories_slug_unique')
        throw new FormError(
          'slug',
          'Slug ini sudah digunakan. Gunakan slug lain.',
          cause,
        );
      throw new FormError(
        '',
        'Nilai ini sudah digunakan. Periksa formulir lalu coba lagi.',
        cause,
      );
    }
    current = current.cause;
  }
  throw error;
}
