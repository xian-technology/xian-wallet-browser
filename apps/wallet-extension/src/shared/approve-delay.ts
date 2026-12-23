/** A site can open an approval under the pointer just before a click. */
export const APPROVE_DELAY_MS = 500;

let shown: { approvalId: string; at: number } | null = null;

/**
 * Keep the approve button disabled until its approval has been visible for
 * APPROVE_DELAY_MS. Rendering the same approval again does not start over.
 * Returns a function that cancels the pending release.
 */
export function holdApproveButton(
  button: Pick<HTMLButtonElement, "disabled">,
  approvalId: string
): () => void {
  const now = performance.now();
  if (shown?.approvalId !== approvalId) {
    shown = { approvalId, at: now };
  }
  const remaining = shown.at + APPROVE_DELAY_MS - now;
  if (remaining <= 0) {
    return () => {};
  }
  button.disabled = true;
  const timer = setTimeout(() => {
    button.disabled = false;
  }, remaining);
  return () => clearTimeout(timer);
}
