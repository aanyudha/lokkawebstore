import {
  detectContentLanguage,
  otherContentLanguage,
  productContentFields,
  categoryContentFields,
  type CategoryContent,
  type ProductContent,
  type ProductContentField,
  type ProductContentLanguage,
} from '../../src/modules/catalog/product-content.js';

const names = { en: 'English', id: 'Bahasa Indonesia' };
const directions = { en: 'English', id: 'Indonesian' };
type TextInput = HTMLInputElement | HTMLTextAreaElement;
type EditorContent = CategoryContent &
  Partial<Pick<ProductContent, 'description'>>;
type SavedContent = EditorContent & {
  locale: ProductContentLanguage;
  revision: string;
};

export function setupBilingualContent(editor: HTMLElement) {
  const translation = editor.querySelector<HTMLElement>(
    '[data-content-translation]',
  );
  const detailsForm = translation?.closest('form');
  if (!translation || !detailsForm) return;
  const root = translation;
  const form = detailsForm;
  const kind =
    root.dataset.contentTranslation === 'category' ? 'category' : 'product';
  const isCategory = kind === 'category';
  const fields = isCategory ? categoryContentFields : productContentFields;
  const saveLabel = isCategory ? 'Save category' : 'Save Product Details';
  const contentLabel = isCategory ? 'Category content' : 'Product Details';
  const failure = `Translation could not be generated. Your ${kind} content has not been changed.`;
  const select = root.querySelector<HTMLSelectElement>(
    '[data-content-language]',
  )!;
  const indicator = root.querySelector<HTMLElement>(
    '[data-content-indicator]',
  )!;
  const generate = root.querySelector<HTMLButtonElement>(
    '[data-generate-content]',
  )!;
  const status = root.querySelector<HTMLElement>('[data-generation-status]')!;
  const action = root.querySelector<HTMLElement>('.bilingual-content-action')!;
  const languageControls = root.querySelector<HTMLElement>(
    '.bilingual-content-language',
  )!;
  const regenerateSlot = root.querySelector<HTMLElement>(
    '.bilingual-regenerate',
  )!;
  const draft = root.querySelector<HTMLDetailsElement>(
    '[data-content-version]',
  )!;
  const heading = root.querySelector<HTMLElement>('[data-version-title]')!;
  const summary = draft.querySelector('summary')!;
  const versionState = root.querySelector<HTMLElement>('[data-version-state]')!;
  const versionNote = root.querySelector<HTMLElement>('[data-version-note]')!;
  const urlWarning = root.querySelector<HTMLElement>('[data-url-warning]')!;
  const approvedSource = root.querySelector<HTMLInputElement>(
    '[data-content-source]',
  )!;
  const sourceRevision = root.querySelector<HTMLInputElement>(
    '[name="sourceRevision"]',
  )!;
  const targetRevision = root.querySelector<HTMLInputElement>(
    '[name="targetRevision"]',
  )!;
  const dialog = editor.querySelector<HTMLDialogElement>(
    '[data-regenerate-dialog]',
  )!;
  const saved = JSON.parse(root.dataset.translations!) as SavedContent[];
  const sourceFields = fields.map(
    (key) => form.elements.namedItem(key) as TextInput,
  );
  const targetFields = [
    ...root.querySelectorAll<TextInput>('[data-translation-field]'),
  ];
  const csrf = (form.elements.namedItem('csrf') as HTMLInputElement).value;
  const savedFor = (locale: ProductContentLanguage) =>
    saved.find((item) => item.locale === locale);
  const sourceValues = () =>
    Object.fromEntries(
      sourceFields.map((field) => [field.name, field.value]),
    ) as EditorContent;
  const targetValues = () =>
    Object.fromEntries(
      targetFields.map((field) => [
        field.dataset.translationField,
        field.value,
      ]),
    ) as EditorContent;
  const initial =
    (JSON.parse(root.dataset.baseContent!) as EditorContent | null) ??
    sourceValues();
  let displayed: ProductContentLanguage | undefined;
  let running = false;
  let generated = false;
  let editedSlug = !!approvedSource.value;
  let confirmedSource = '';

  function sourceLanguage(): ProductContentLanguage | undefined {
    return (approvedSource.value ||
      select.value ||
      detectContentLanguage(sourceValues())) as
      ProductContentLanguage | undefined;
  }

  function arm(source: ProductContentLanguage) {
    if (!approvedSource.value) {
      approvedSource.value = source;
      sourceRevision.value = savedFor(source)?.revision ?? '';
      targetRevision.value =
        savedFor(otherContentLanguage(source))?.revision ?? '';
    }
    for (const field of targetFields) {
      field.name = 'translation-' + field.dataset.translationField;
      field.disabled = false;
    }
    targetFields[0]!.required = true;
  }

  function resetDraft() {
    approvedSource.value = '';
    generated = false;
    editedSlug = false;
    for (const field of targetFields) {
      field.removeAttribute('name');
      field.required = false;
    }
    displayed = undefined;
    form.removeAttribute('data-editor-unsaved');
  }

  function refresh() {
    const source = sourceLanguage();
    const target = source && otherContentLanguage(source);
    const savedTarget = target && savedFor(target);
    const hasDraft = !!approvedSource.value;
    const regenerating = !!savedTarget || hasDraft;
    const actionSlot = regenerating ? regenerateSlot : languageControls;
    if (action.parentElement !== actionSlot) actionSlot.append(action);
    indicator.textContent = source
      ? select.value
        ? `Source: ${names[source]}`
        : `Detected: ${names[source]}`
      : 'Choose a language if it cannot be detected.';
    generate.disabled = !source || running;
    generate.textContent = target
      ? running
        ? `Generating ${directions[target]}…`
        : `${regenerating ? 'Regenerate' : 'Generate'} ${directions[target]}`
      : 'Generate other language';
    heading.textContent = target ? names[target] : 'Other language';
    versionState.textContent = hasDraft
      ? 'Unsaved'
      : savedTarget
        ? 'Saved'
        : '';
    versionNote.textContent = source
      ? `${generated ? 'Generated from' : 'From'} ${names[source]} · ${saveLabel} to apply`
      : '';

    if (!approvedSource.value && target !== displayed) {
      for (const field of targetFields)
        field.value = savedTarget
          ? (savedTarget[
              field.dataset.translationField as ProductContentField
            ] ?? '')
          : '';
    }
    displayed = target || undefined;
    for (const field of targetFields) {
      field.disabled = !target;
      field.setAttribute(
        'aria-label',
        `${target ? names[target] : 'Other language'}: ${field.dataset.translationLabel}`,
      );
    }
    const published = root.dataset.savedStatus === 'active';
    const changedTargetSlug =
      !!approvedSource.value &&
      savedTarget &&
      savedTarget.slug !== targetValues().slug.trim();
    const changedBaseSlug =
      root.dataset.savedSlug &&
      root.dataset.savedSlug !== sourceValues().slug.trim();
    urlWarning.hidden = !published || !(changedTargetSlug || changedBaseSlug);
    urlWarning.textContent = urlWarning.hidden
      ? ''
      : `Saving this slug change will change an existing public ${kind} URL.`;
  }

  if (approvedSource.value) arm(approvedSource.value as ProductContentLanguage);
  else resetDraft();
  refresh();

  select.addEventListener('change', () => {
    const selected = select.value || detectContentLanguage(sourceValues());
    if (approvedSource.value && selected !== approvedSource.value) {
      if (
        !window.confirm(
          'Changing the source language will discard the unsaved translated draft. Continue?',
        )
      ) {
        select.value = approvedSource.value;
      } else {
        resetDraft();
      }
    }
    status.textContent = '';
    refresh();
  });
  for (const field of sourceFields) field.addEventListener('input', refresh);
  draft.addEventListener('toggle', () => {
    if (draft.open && !sourceLanguage()) {
      draft.open = false;
      select.focus();
    }
  });
  draft.addEventListener('input', (event) => {
    const source = sourceLanguage();
    if (
      !source ||
      !(event.target instanceof HTMLElement) ||
      !event.target.hasAttribute('data-translation-field')
    )
      return;
    if (event.target.dataset.translationField === 'slug') editedSlug = true;
    arm(source);
    refresh();
  });
  form.addEventListener(
    'invalid',
    (event) => {
      if (event.target instanceof Node && draft.contains(event.target))
        draft.open = true;
    },
    true,
  );

  form.addEventListener('submit', (event) => {
    const savedSource = savedFor(
      approvedSource.value as ProductContentLanguage,
    );
    if (!savedSource) return;
    const values = sourceValues();
    const replacing = fields.some(
      (key) =>
        key !== 'slug' &&
        savedSource[key] !== initial[key] &&
        savedSource[key] !== values[key],
    );
    const signature = JSON.stringify([approvedSource.value, values]);
    if (!replacing || confirmedSource === signature) return;
    if (
      window.confirm(
        `Saving will replace independently edited ${names[savedSource.locale]} source text with the ${contentLabel} above. Continue?`,
      )
    ) {
      confirmedSource = signature;
    } else {
      event.preventDefault();
    }
  });

  async function requestDraft() {
    const source = sourceLanguage();
    if (!source || running) return;
    const values = sourceValues();
    const before = targetValues();
    const previousTarget = approvedSource.value;
    running = true;
    status.textContent = '';
    refresh();
    try {
      const response = await fetch(
        `/admin/${isCategory ? 'categories' : 'products'}/translation-draft`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...values,
            csrf,
            sourceLanguage: source,
            [kind + 'Id']: root.dataset.recordId,
          }),
        },
      );
      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as {
          message?: string;
        } | null;
        status.textContent =
          response.status === 503
            ? 'Automatic translation unavailable · Manual editing is still available.'
            : response.status === 422 && result?.message
              ? result.message
              : failure;
        return;
      }
      const result: { content: EditorContent } = await response.json();
      if (
        sourceLanguage() !== source ||
        JSON.stringify(values) !== JSON.stringify(sourceValues()) ||
        previousTarget !== approvedSource.value ||
        JSON.stringify(before) !== JSON.stringify(targetValues())
      ) {
        status.textContent = `The ${kind} content changed during generation. Generate again to review the latest version.`;
        return;
      }
      arm(source);
      for (const field of targetFields) {
        const key = field.dataset.translationField as ProductContentField;
        if (key !== 'slug' || !editedSlug)
          field.value = result.content[key] ?? '';
      }
      generated = true;
      draft.open = true;
      summary.focus();
      form.dispatchEvent(new Event('input', { bubbles: true }));
    } catch {
      status.textContent = failure;
    } finally {
      running = false;
      refresh();
    }
  }

  generate.addEventListener('click', () => {
    const source = sourceLanguage();
    if (!source) return;
    const target = otherContentLanguage(source);
    const savedTarget = savedFor(target);
    if (savedTarget || approvedSource.value) {
      const publicUrl =
        isCategory && savedTarget && root.dataset.savedStatus === 'active';
      const urlNotice = publicUrl
        ? !urlWarning.hidden
          ? ' The draft contains a public URL change. Check its slug before saving.'
          : ' Regeneration keeps the existing public category URL.'
        : '';
      dialog.querySelector('[data-regenerate-message]')!.textContent =
        `${names[target]} ${isCategory ? 'category ' : ''}content already exists. Regenerating will replace the draft text. Review it before saving.${urlNotice}`;
      if (isCategory)
        dialog.querySelector('[data-regenerate-confirm]')!.textContent =
          `Regenerate ${directions[target]}`;
      dialog.showModal();
    } else {
      void requestDraft();
    }
  });
  dialog
    .querySelector('[data-regenerate-cancel]')!
    .addEventListener('click', () => dialog.close());
  dialog
    .querySelector('[data-regenerate-confirm]')!
    .addEventListener('click', () => {
      dialog.close();
      void requestDraft();
    });
}
