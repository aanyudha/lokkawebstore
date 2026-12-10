import {
  hasLocalizedNameContent,
  otherContentLanguage,
  productTextFields,
  type ProductContentLanguage,
  type ProductText,
} from './product-content.js';

export interface ProductTranslationGenerator {
  translateProductContent(
    source: ProductContentLanguage,
    content: ProductText,
  ): Promise<ProductText>;
}

export function createDeepLProductTranslationGenerator(
  apiKey: string,
  transport = fetch,
): ProductTranslationGenerator {
  const host = apiKey.endsWith(':fx') ? 'api-free.deepl.com' : 'api.deepl.com';
  return {
    async translateProductContent(source, content) {
      const target = otherContentLanguage(source);
      const fields = productTextFields.filter(
        (field) =>
          content[field] &&
          (field !== 'name' || hasLocalizedNameContent(content.name, source)),
      );
      if (!fields.length) return { ...content };
      const request = JSON.stringify({
        text: fields.map((field) => content[field]),
        source_lang: source.toUpperCase(),
        target_lang: target === 'en' ? 'EN-US' : 'ID',
        context: (content.shortDescription || content.description).slice(
          0,
          500,
        ),
        preserve_formatting: true,
      });
      if (Buffer.byteLength(request) > 128 * 1024)
        throw new Error('Translation text is too large.');
      const response = await transport(`https://${host}/v2/translate`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `DeepL-Auth-Key ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: request,
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error('Translation provider failed.');
      const payload: { translations?: { text?: unknown }[] } =
        await response.json();
      if (
        !Array.isArray(payload.translations) ||
        payload.translations.length !== fields.length
      )
        throw new Error('Invalid translation response.');
      const translated = { ...content };
      for (const [index, field] of fields.entries()) {
        const text = payload.translations[index]?.text;
        if (typeof text !== 'string' || !text.trim())
          throw new Error('Invalid translation response.');
        translated[field] = text;
      }
      return translated;
    },
  };
}
