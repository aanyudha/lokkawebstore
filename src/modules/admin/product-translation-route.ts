import type { FastifyInstance } from 'fastify';
import {
  detectContentLanguage,
  hasLocalizedNameContent,
  otherContentLanguage,
} from '../catalog/product-content.js';
import {
  readProductContent,
  readProductText,
} from '../catalog/product-content-input.js';
import type { ProductTranslationGenerator } from '../catalog/product-translation-generator.js';
import type { Catalog } from '../catalog/service.js';
import { choice, FormError, id, type Form } from '../catalog/validation.js';

export function registerProductTranslationRoute(
  admin: FastifyInstance,
  catalog: Catalog,
  generator?: ProductTranslationGenerator,
) {
  admin.post<{ Body: Form }>(
    '/products/translation-draft',
    {
      bodyLimit: 160 * 1024,
      config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      let input;
      let source;
      let preservedSlug;
      try {
        const form = request.body ?? {};
        input = readProductText(form);
        source = form.sourceLanguage
          ? choice(form, 'sourceLanguage', ['en', 'id'])
          : detectContentLanguage(input);
        if (!source)
          throw new FormError('sourceLanguage', 'Choose the source language.');
        if (form.productId) {
          const product = await catalog.product(
            id(form.productId, 'productId'),
          );
          const saved = await catalog.productTranslationFor(
            product.id,
            otherContentLanguage(source),
          );
          if (
            saved &&
            (product.status === 'active' || saved.slug !== product.slug)
          )
            preservedSlug = saved.slug;
        }
      } catch (error) {
        if (!(error instanceof FormError)) throw error;
        return reply.code(422).send({ message: error.message });
      }
      if (!generator)
        return reply.code(503).send({
          message:
            'Automatic translation is unavailable. You can edit the other version manually.',
        });
      try {
        const result = await generator.translateProductContent(source, input);
        const name = hasLocalizedNameContent(input.name, source)
          ? result.name
          : input.name;
        const content = readProductContent({
          ...result,
          name,
          slug: preservedSlug,
        });
        return { content, source, target: otherContentLanguage(source) };
      } catch {
        return reply.code(502).send({
          message:
            'Translation could not be generated. Your product content has not been changed.',
        });
      }
    },
  );
}
