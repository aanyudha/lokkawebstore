function formState(form: HTMLFormElement) {
  const values = [];
  for (const field of Array.from(form.elements)) {
    if (
      field.hasAttribute('data-ignore-dirty') ||
      (field.hasAttribute('data-translation-field') &&
        !form.querySelector<HTMLInputElement>('[data-content-source]')?.value)
    )
      continue;
    if (
      field instanceof HTMLInputElement &&
      (field.type !== 'hidden' || field.hasAttribute('data-track-dirty')) &&
      field.type !== 'file'
    ) {
      if (field.type === 'checkbox' || field.type === 'radio') {
        values.push(field.checked);
      } else {
        values.push(field.value, field.validity.badInput);
      }
    } else if (field instanceof HTMLTextAreaElement) {
      values.push(field.value);
    } else if (field instanceof HTMLSelectElement) {
      values.push(Array.from(field.selectedOptions, (option) => option.value));
    }
  }
  return JSON.stringify(values);
}

const reviewLabels: Record<string, string> = {
  details: 'Go to product details',
  variant: 'Save variant first',
  upload: 'Go to image upload',
  image: 'Go to image details',
};

export function protectAdminEditor(editor: HTMLElement) {
  const dialog = editor.querySelector<HTMLDialogElement>(
    '[data-editor-dialog]',
  );
  const message = dialog?.querySelector<HTMLElement>('#editor-warning-message');
  const review = dialog?.querySelector<HTMLElement>('[data-editor-review]');
  const upload = editor.querySelector<HTMLInputElement>(
    'input[type="file"][data-editor-focus]',
  );
  const uploadForm = upload?.form;
  const selection = editor.querySelector<HTMLElement>(
    '#product-image-selection',
  );
  const forms = Array.from(
    editor.querySelectorAll<HTMLFormElement>('[data-editor-form]'),
  );
  const baseline = new Map(forms.map((form) => [form, formState(form)]));
  const dirty = new Set<HTMLFormElement>();
  // Files already present at page initialization belong to the clean baseline.
  let userSelectedFiles = false;
  let pending: { form: HTMLFormElement; submitter: HTMLElement | null } | null =
    null;
  let approved: HTMLFormElement | null = null;

  function beforeUnload(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = true;
  }

  function selectedFileCount() {
    return userSelectedFiles ? (upload?.files?.length ?? 0) : 0;
  }

  function refresh(form: HTMLFormElement) {
    const isUpload = form === uploadForm;
    const count = isUpload ? selectedFileCount() : 0;
    if (isUpload) {
      if (!count) userSelectedFiles = false;
      if (selection)
        selection.textContent = count
          ? `${count} ${count === 1 ? 'image' : 'images'} selected · Not uploaded yet`
          : '';
    }
    const changed =
      count > 0 ||
      form.hasAttribute('data-editor-unsaved') ||
      baseline.get(form) !== formState(form);
    if (changed) dirty.add(form);
    else dirty.delete(form);
    form.querySelector<HTMLElement>('[data-editor-dirty]')!.hidden = !changed;
    if (dirty.size) window.addEventListener('beforeunload', beforeUnload);
    else window.removeEventListener('beforeunload', beforeUnload);
  }

  upload?.addEventListener('change', (event) => {
    if (event.isTrusted) userSelectedFiles = !!upload.files?.length;
  });
  for (const form of forms) {
    form.addEventListener('input', () => refresh(form));
    form.addEventListener('change', () => refresh(form));
    form.addEventListener('reset', () => queueMicrotask(() => refresh(form)));
  }
  // On a history restore, the browser may populate files without a selection
  // in this document. Refresh can clear a selection, but cannot create one.
  window.addEventListener('pageshow', () => forms.forEach(refresh));

  editor.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
    // Recheck the controls in case the browser autofilled them before submission.
    forms.forEach(refresh);
    const otherForms = forms.filter((item) => item !== form && dirty.has(item));
    if (
      approved === form ||
      !otherForms.length ||
      !dialog ||
      !message ||
      !review
    ) {
      userSelectedFiles = false;
      dirty.clear();
      window.removeEventListener('beforeunload', beforeUnload);
      return;
    }

    event.preventDefault();
    pending = { form, submitter: event.submitter };
    const first = otherForms[0]!;
    const savingDetails = form.dataset.editorForm === 'details';
    if (otherForms.length > 1) {
      message.textContent =
        'You have unsaved changes in the forms below. This action reloads the page. Review those forms first, or continue and discard their changes.';
    } else if (savingDetails && first.dataset.editorForm === 'variant') {
      message.textContent =
        'You have an unsaved variant. Saving product details will reload this page and discard those variant changes.';
    } else if (
      savingDetails &&
      uploadForm === first &&
      selectedFileCount() > 0
    ) {
      message.textContent =
        'You selected images that have not been uploaded yet. Upload them before saving product details, or continue and discard the selection.';
    } else {
      message.textContent = `You have unsaved changes in ${first.dataset.editorLabel}. This action reloads the page and discards those changes.`;
    }

    review.replaceChildren(
      ...otherForms.map((item) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent =
          otherForms.length === 1
            ? reviewLabels[item.dataset.editorForm!]!
            : `Go to ${item.dataset.editorLabel}`;
        button.addEventListener('click', () => {
          dialog.close();
          const target =
            item.querySelector<HTMLElement>('[data-editor-focus]') ??
            item.querySelector<HTMLElement>(
              'input:not([type="hidden"]):not(:disabled)',
            );
          target?.focus({ preventScroll: true });
          target?.scrollIntoView({
            block: 'center',
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)')
              .matches
              ? 'instant'
              : 'smooth',
          });
        });
        return button;
      }),
    );
    event.submitter?.focus({ preventScroll: true });
    dialog.showModal();
    review.querySelector('button')?.focus();
  });

  if (!dialog) return;
  dialog
    .querySelector('[data-editor-cancel]')!
    .addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (!dialog.open) pending = null;
  });
  dialog
    .querySelector('[data-editor-discard]')!
    .addEventListener('click', () => {
      if (!pending) return;
      const { form, submitter } = pending;
      dialog.close();
      approved = form;
      try {
        form.requestSubmit(submitter ?? undefined);
      } finally {
        approved = null;
      }
    });
}
