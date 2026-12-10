export const productTextLimits = {
  name: 200,
  shortDescription: 500,
  description: 20000,
  seoTitle: 150,
  seoDescription: 320,
} as const;

export type ProductTextField = keyof typeof productTextLimits;
export const productTextFields = Object.keys(
  productTextLimits,
) as ProductTextField[];
export const productContentFields = [
  'name',
  'slug',
  'shortDescription',
  'description',
  'seoTitle',
  'seoDescription',
] as const;
export type ProductContentField = (typeof productContentFields)[number];
export type ProductContentLanguage = 'en' | 'id';
export type ProductText = Record<ProductTextField, string>;
export type ProductContent = Record<ProductContentField, string>;
export type ContentKind = 'product' | 'category';
export type CategoryText = Omit<ProductText, 'description'>;
export type CategoryContent = Omit<ProductContent, 'description'>;
export const categoryContentFields = productContentFields.filter(
  (field): field is keyof CategoryContent => field !== 'description',
);

export function otherContentLanguage(
  language: ProductContentLanguage,
): ProductContentLanguage {
  return language === 'en' ? 'id' : 'en';
}

const english = new Set(
  'a an and the with for from this these made designed features fabric lightweight soft contemporary collection piece two relaxed shirt top dress skirt pants trousers jacket cotton woven fit your wear paired crafted blend silhouette lace long sleeve'.split(
    ' ',
  ),
);
const indonesian = new Set(
  'yang dan dengan untuk dari ini tersebut tanpa dibuat berbahan bahan bermotif motif perpaduan hangat koleksi atasan bawahan kemeja rok celana gaun potongan ringan nyaman halus cocok aksen lengan panjang pendek tampilan menampilkan'.split(
    ' ',
  ),
);

function languageEvidence(text: string) {
  const words = new Set(text.toLowerCase().match(/\p{L}+/gu));
  const count = (language: Set<string>) =>
    [...words].filter((word) => language.has(word)).length;
  return { en: count(english), id: count(indonesian) };
}

export function detectContentLanguage(
  content: Partial<ProductText>,
): ProductContentLanguage | undefined {
  const fields = [
    'description',
    'shortDescription',
    'seoDescription',
    'seoTitle',
  ] as const;
  let en = 0;
  let id = 0;
  for (const field of fields) {
    const evidence = languageEvidence(content[field] ?? '');
    if (evidence.en >= 2 && evidence.en >= 2 * evidence.id + 1) return 'en';
    if (evidence.id >= 2 && evidence.id >= 2 * evidence.en + 1) return 'id';
    en += evidence.en;
    id += evidence.id;
  }
  // A product name can reinforce other text, but cannot determine a language.
  const name = languageEvidence(content.name ?? '');
  if (en >= 2 && en >= 2 * id + 1 && en + Math.min(name.en, 1) >= 3)
    return 'en';
  if (id >= 2 && id >= 2 * en + 1 && id + Math.min(name.id, 1) >= 3)
    return 'id';
}

export function hasLocalizedNameContent(
  name: string,
  source: ProductContentLanguage,
) {
  return /\s/u.test(name) && languageEvidence(name)[source] > 0;
}
