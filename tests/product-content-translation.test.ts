import { describe, expect, it, vi } from 'vitest';
import { detectContentLanguage } from '../src/modules/catalog/product-content.js';
import { createDeepLProductTranslationGenerator } from '../src/modules/catalog/product-translation-generator.js';

describe('product content translation', () => {
  it('uses description evidence in both directions and leaves neutral names unclassified', () => {
    expect(detectContentLanguage({ name: 'Arunika' })).toBeUndefined();
    expect(
      detectContentLanguage({ name: 'Arunika Set', seoTitle: 'LOKKA' }),
    ).toBeUndefined();
    expect(
      detectContentLanguage({
        description:
          'Perpaduan hangat batik tulis dan aksen lurik dengan potongan ringan.',
        shortDescription: 'A contemporary top made with cotton.',
      }),
    ).toBe('id');
    expect(
      detectContentLanguage({
        shortDescription: 'A contemporary two-piece set with a relaxed fit.',
      }),
    ).toBe('en');
  });

  it('maps DeepL requests and responses without sending neutral names or empty fields', async () => {
    const transport = vi.fn<typeof fetch>(async () =>
      Response.json({ translations: [{ text: 'A lightweight top.' }] }),
    );
    const generator = createDeepLProductTranslationGenerator(
      'fake-key:fx',
      transport,
    );
    const input = {
      name: 'Arunika',
      description: '',
      seoTitle: '',
      seoDescription: '',
      shortDescription: 'Atasan dengan bahan ringan.',
    };
    await expect(
      generator.translateProductContent('id', input),
    ).resolves.toEqual({
      ...input,
      shortDescription: 'A lightweight top.',
    });
    const [url, request] = transport.mock.calls[0]!;
    expect(url).toBe('https://api-free.deepl.com/v2/translate');
    expect(request?.headers).toMatchObject({
      Authorization: 'DeepL-Auth-Key fake-key:fx',
    });
    expect(JSON.parse(request?.body as string)).toMatchObject({
      text: [input.shortDescription],
      source_lang: 'ID',
      target_lang: 'EN-US',
    });
    transport.mockResolvedValueOnce(Response.json({ translations: [] }));
    await expect(
      generator.translateProductContent('en', input),
    ).rejects.toThrow('Invalid translation response.');
    expect(
      JSON.parse(transport.mock.calls[1]![1]?.body as string),
    ).toMatchObject({
      source_lang: 'EN',
      target_lang: 'ID',
    });
  });
});
