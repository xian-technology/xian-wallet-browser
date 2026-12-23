import { escapeAttribute } from "./format";

const SIZE = 5;
const HALF = Math.ceil(SIZE / 2);
/** Half of the independent cells are inked, so no address gets a blank or solid seal. */
const INKED = Math.round((SIZE * HALF) / 2);

/** FNV-1a: spreads near-identical addresses to unrelated seals. */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    value = Math.imul(value ^ text.charCodeAt(i), 0x01000193);
  }
  return value >>> 0;
}

/**
 * An account's carved seal: a mirrored 5×5 pattern derived from its address.
 * It helps to tell accounts apart at a glance; it never replaces the address.
 * The picture of the account's name covers it once loaded.
 */
export function accountSealCells(address: string): boolean[][] {
  const inked = new Set(
    Array.from({ length: SIZE * HALF }, (_, cell) => cell)
      .sort((a, b) => hash(`${address}:${a}`) - hash(`${address}:${b}`))
      .slice(0, INKED)
  );
  return Array.from({ length: SIZE }, (_, row) =>
    Array.from({ length: SIZE }, (_, column) =>
      inked.has(row * HALF + Math.min(column, SIZE - 1 - column))
    )
  );
}

export function renderAccountSeal(address: string, image: string | null = null): string {
  const path = accountSealCells(address)
    .flatMap((row, y) => row.map((inked, x) => (inked ? `M${x} ${y}h1v1h-1z` : "")))
    .join("");
  const picture = image ? `<img data-avatar-image src="${escapeAttribute(image)}" alt="" />` : "";
  return `<span class="account-seal" aria-hidden="true"><svg viewBox="0 0 ${SIZE} ${SIZE}" shape-rendering="crispEdges"><path d="${path}"/></svg>${picture}</span>`;
}
