function formState(form: HTMLFormElement) {
  const values = [];
  for (const field of Array.from(form.elements)) {
    if (field instanceof HTMLInputElement && field.type !== 'hidden') {
      if (field.type === 'checkbox' || field.type === 'radio') {
        values.push(field.checked);
      } else if (field.type === 'file') {
        values.push(field.files?.length ?? 0);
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

export function protectProductEditor(editor: HTMLElement) {
  const dialog = editor.querySelector<HTMLDialogElement>(
    '[data-editor-dialog]',
  )!;
  const message = dialog.querySelector<HTMLElement>('#editor-warning-message')!;
  const review = dialog.querySelector<HTMLElement>('[data-editor-review]')!;
  const upload = editor.querySelector<HTMLInputElement>(
    'input[type="file"][data-editor-focus]',
  );
  const selection = editor.querySelector<HTMLElement>(
    '#product-image-selection',
  );
  const forms = Array.from(
    editor.querySelectorAll<HTMLFormElement>('[data-editor-form]'),
  );
  const baseline = new Map(forms.map((form) => [form, formState(form)]));
  const dirty = new Set<HTMLFormElement>();
  let pending: { form: HTMLFormElement; submitter: HTMLElement | null } | null =
    null;
  let approved: HTMLFormElement | null = null;

  function beforeUnload(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = true;
  }

  function refresh(form: HTMLFormElement) {
    const changed = baseline.get(form) !== formState(form);
    if (changed) dirty.add(form);
    else dirty.delete(form);
    form.querySelector<HTMLElement>('[data-editor-dirty]')!.hidden = !changed;
    if (upload?.form === form && selection) {
      const count = upload.files?.length ?? 0;
      selection.textContent = count
        ? `${count} ${count === 1 ? 'image' : 'images'} selected · Not uploaded yet`
        : '';
    }
    if (dirty.size) window.addEventListener('beforeunload', beforeUnload);
    else window.removeEventListener('beforeunload', beforeUnload);
  }

  for (const form of forms) {
    form.addEventListener('input', () => refresh(form));
    form.addEventListener('change', () => refresh(form));
    form.addEventListener('reset', () => queueMicrotask(() => refresh(form)));
  }
  window.addEventListener('pageshow', () => forms.forEach(refresh));

  editor.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
    // Recheck the controls in case the browser autofilled them before submission.
    forms.forEach(refresh);
    const otherForms = forms.filter((item) => item !== form && dirty.has(item));
    if (approved === form || !otherForms.length) {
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
      upload?.form === first &&
      upload.files?.length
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
