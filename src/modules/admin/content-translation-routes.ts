import type { FastifyInstance } from 'fastify';
import {
  detectContentLanguage,
  hasLocalizedNameContent,
  otherContentLanguage,
} from '../catalog/product-content.js';
import {
  readProductContent,
  readProductText,
  readCategoryContent,
  readCategoryText,
} from '../catalog/product-content-input.js';
import type { ContentTranslationGenerator } from '../catalog/content-translation-generator.js';
import type { Catalog } from '../catalog/service.js';
import { choice, FormError, id, type Form } from '../catalog/validation.js';

export function registerContentTranslationRoutes(
  admin: FastifyInstance,
  catalog: Catalog,
  generator?: ContentTranslationGenerator,
) {
  const editors = [
    {
      kind: 'product',
      path: 'products',
      size: 160 * 1024,
      readText: readProductText,
      readContent: readProductContent,
      find: catalog.product,
      findTranslation: catalog.productTranslationFor,
    },
    {
      kind: 'category',
      path: 'categories',
      size: 16 * 1024,
      readText: readCategoryText,
      readContent: readCategoryContent,
      find: catalog.category,
      findTranslation: catalog.categoryTranslationFor,
    },
  ] as const;
  for (const editor of editors)
    admin.post<{ Body: Form }>(
      `/${editor.path}/translation-draft`,
      {
        bodyLimit: editor.size,
        config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
      },
      async (request, reply) => {
        let input;
        let source;
        let preservedSlug;
        try {
          const form = request.body ?? {};
          input = editor.readText(form);
          source = form.sourceLanguage
            ? choice(form, 'sourceLanguage', ['en', 'id'])
            : detectContentLanguage(input);
          if (!source)
            throw new FormError(
              'sourceLanguage',
              'Choose the source language.',
            );
          const idField = editor.kind + 'Id';
          if (form[idField]) {
            const record = await editor.find(id(form[idField], idField));
            const saved = await editor.findTranslation(
              record.id,
              otherContentLanguage(source),
            );
            if (
              saved &&
              (record.status === 'active' || saved.slug !== record.slug)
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
          const result = await generator.translateContent(
            source,
            input,
            editor.kind,
          );
          const name =
            editor.kind === 'category' ||
            hasLocalizedNameContent(input.name, source)
              ? result.name
              : input.name;
          const content = editor.readContent({
            ...result,
            name,
            slug: preservedSlug,
          });
          return { content, source, target: otherContentLanguage(source) };
        } catch {
          return reply.code(502).send({
            message: `Translation could not be generated. Your ${editor.kind} content has not been changed.`,
          });
        }
      },
    );
}
