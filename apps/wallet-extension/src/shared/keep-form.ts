type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function fieldsOf(root: ParentNode): Field[] {
  return [...root.querySelectorAll<Field>("input[id], textarea[id], select[id]")].filter(
    (field) => field.type !== "file"
  );
}

/** Selection exists only on text fields; the others answer with null or throw. */
function selectionOf(element: Element | null): [number, number] | null {
  const { selectionStart, selectionEnd } = (element ?? {}) as HTMLInputElement;
  return selectionStart == null || selectionEnd == null ? null : [selectionStart, selectionEnd];
}

/**
 * Pages are redrawn from state, which does not hold what is being typed. Call
 * this before a redraw and its result afterwards: typed text, ticked boxes,
 * opened sections, focus and cursor are back in their fields (matched by id).
 */
export function keepForm(root: ParentNode): () => void {
  const fields = fieldsOf(root).map((field) => ({
    id: field.id,
    value: field.value,
    checked: (field as HTMLInputElement).checked
  }));
  const opened = [...root.querySelectorAll<HTMLDetailsElement>("details[id]")].map(({ id, open }) => ({ id, open }));
  const focused = document.activeElement;
  const selection = selectionOf(focused);

  return () => {
    const find = <T extends Element>(id: string) => root.querySelector<T>(`#${CSS.escape(id)}`);
    for (const { id, value, checked } of fields) {
      const field = find<Field>(id);
      if (field) {
        field.value = value;
        (field as HTMLInputElement).checked = checked;
      }
    }
    for (const { id, open } of opened) {
      const details = find<HTMLDetailsElement>(id);
      if (details) {
        details.open = open;
      }
    }
    const next = focused?.id ? find<HTMLInputElement>(focused.id) : null;
    next?.focus({ preventScroll: true });
    if (next && selection) {
      next.setSelectionRange(...selection);
    }
  };
}
