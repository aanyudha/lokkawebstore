import { choice, FormError, slug, textField, type Form } from './validation.js';
import {
  otherContentLanguage,
  productContentFields,
  productTextFields,
  productTextLimits,
  type ProductContent,
  type ProductText,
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

export function contentValues(content: ProductContent) {
  return {
    ...content,
    shortDescription: content.shortDescription || null,
    description: content.description || null,
    seoTitle: content.seoTitle || null,
    seoDescription: content.seoDescription || null,
  };
}

export function readBilingualContent(form: Form) {
  if (form.contentSource === undefined || form.contentSource === '') return;
  const source = choice(form, 'contentSource', ['en', 'id']);
  const targetForm = Object.fromEntries(
    productContentFields.map((field) => [field, form['translation-' + field]]),
  );
  try {
    return {
      source,
      target: otherContentLanguage(source),
      content: contentValues(readProductContent(targetForm)),
      sourceRevision: textField(form, 'sourceRevision', 60),
      targetRevision: textField(form, 'targetRevision', 60),
    };
  } catch (error) {
    if (
      error instanceof FormError &&
      productContentFields.some((field) => field === error.field)
    )
      throw new FormError('translation-' + error.field, error.message);
    throw error;
  }
}
