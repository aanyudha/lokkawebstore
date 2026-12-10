import { choice, FormError, slug, textField, type Form } from './validation.js';
import {
  otherContentLanguage,
  productContentFields,
  productTextFields,
  productTextLimits,
  type ProductContent,
  type ProductText,
  type CategoryContent,
  type CategoryText,
} from './product-content.js';

export function readProductText(form: Form): ProductText {
  return Object.fromEntries(
    productTextFields.map((field) => [
      field,
      textField(form, field, productTextLimits[field], field === 'name'),
    ]),
  ) as ProductText;
}

export function readProductContent(form: Form): ProductContent {
  const text = readProductText(form);
  return { ...text, slug: slug(form, text.name) };
}

export function readCategoryText(form: Form): CategoryText {
  return {
    name: textField(form, 'name', 150, true),
    shortDescription: textField(
      form,
      'shortDescription',
      productTextLimits.shortDescription,
    ),
    seoTitle: textField(form, 'seoTitle', productTextLimits.seoTitle),
    seoDescription: textField(
      form,
      'seoDescription',
      productTextLimits.seoDescription,
    ),
  };
}

export function readCategoryContent(form: Form): CategoryContent {
  const text = readCategoryText(form);
  return { ...text, slug: slug(form, text.name) };
}

export function categoryContentValues(content: CategoryContent) {
  return {
    ...content,
    shortDescription: content.shortDescription || null,
    seoTitle: content.seoTitle || null,
    seoDescription: content.seoDescription || null,
  };
}

export function contentValues(content: ProductContent) {
  return {
    ...categoryContentValues(content),
    description: content.description || null,
  };
}

export function readBilingualContent<T>(
  form: Form,
  readContent: (form: Form) => T,
  fields: readonly string[] = productContentFields,
) {
  if (form.contentSource === undefined || form.contentSource === '') return;
  const source = choice(form, 'contentSource', ['en', 'id']);
  const targetForm = Object.fromEntries(
    fields.map((field) => [field, form['translation-' + field]]),
  );
  try {
    return {
      source,
      target: otherContentLanguage(source),
      content: readContent(targetForm),
      sourceRevision: textField(form, 'sourceRevision', 60),
      targetRevision: textField(form, 'targetRevision', 60),
    };
  } catch (error) {
    if (error instanceof FormError && fields.includes(error.field))
      throw new FormError('translation-' + error.field, error.message);
    throw error;
  }
}
