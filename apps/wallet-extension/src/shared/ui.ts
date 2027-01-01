import { formatChiWithXianCost, formatNumber, formatXianFee, type WalletFeeEstimate } from "@xian-tech/wallet-core";
import { escapeAttribute, escapeHtml } from "./format";
import { ICONS } from "./icons";

/*
 * The wallet's building blocks. Text parameters are plain text and get escaped
 * here; parameters named *Html are markup the caller already made safe.
 */

/** Attributes to put on an element. `true` writes a bare attribute. */
export type Attributes = Record<string, string | number | boolean | undefined>;

export function renderAttributes(attributes: Attributes): string {
  return Object.entries(attributes)
    .filter(([, value]) => value !== undefined && value !== false)
    .map(([name, value]) => (value === true ? name : `${name}="${escapeAttribute(value)}"`))
    .join(" ");
}

export interface ListRow {
  leadHtml?: string;
  title: string;
  note?: string;
  noteMono?: boolean;
  value?: string;
  /** Something this row needs from the user, shown in the warning tone. */
  /** What is wrong, in place of the value. */
  attention?: string;
  endHtml?: string;
  /** `button` acts in place, `a` leaves the page, `div` only shows. */
  tag?: "button" | "a" | "div";
  /** Buttons beside the row, each with its own purpose. */
  actionsHtml?: string;
  className?: string;
  attributes?: Attributes;
}

export function renderRow(row: ListRow): string {
  return row.actionsHtml
    ? `<div class="row-split">${renderRowBody(row)}<span class="row-actions">${row.actionsHtml}</span></div>`
    : renderRowBody(row);
}

function renderRowBody(row: ListRow): string {
  const tag = row.tag ?? "button";
  const attributes = renderAttributes({
    ...(tag === "button" ? { type: "button" } : {}),
    ...(tag === "a" ? { target: "_blank", rel: "noopener" } : {}),
    ...row.attributes
  });
  return `
    <${tag} class="${`row ${row.className ?? ""}`.trim()}" ${attributes}>
      ${row.leadHtml ?? ""}
      <span class="row-text">
        <span class="row-title">${escapeHtml(row.title)}</span>
        ${row.note ? `<span class="row-note${row.noteMono ? " mono" : ""}">${escapeHtml(row.note)}</span>` : ""}
      </span>
      ${row.attention ? `<span class="pill pill-warning">${escapeHtml(row.attention)}</span>` : ""}
      ${row.value && !row.attention ? `<span class="row-value">${escapeHtml(row.value)}</span>` : ""}
      ${row.endHtml ?? ""}
    </${tag}>
  `;
}

/** A titled group of rows, the unit every list in the wallet is made of. */
export function renderGroup(rowsHtml: string, title = "", endHtml = ""): string {
  const head = title || endHtml
    ? `<div class="group-head"><h2 class="group-title">${escapeHtml(title)}</h2>${endHtml}</div>`
    : "";
  return `<section class="group">${head}<div class="rows">${rowsHtml}</div></section>`;
}

export function renderIconButton(label: string, iconHtml: string, attributes: Attributes): string {
  return `<button type="button" class="icon-button" aria-label="${escapeAttribute(label)}" title="${escapeAttribute(label)}" ${renderAttributes(attributes)}>${iconHtml}</button>`;
}

/** What a page shows when it has nothing to list yet. */
export function renderEmpty(iconHtml: string, title: string, copy: string, actionHtml = ""): string {
  return `
    <div class="empty">
      <span class="empty-icon" aria-hidden="true">${iconHtml}</span>
      <h2>${escapeHtml(title)}</h2>
      <p class="muted">${escapeHtml(copy)}</p>
      ${actionHtml}
    </div>
  `;
}

export function rowIcon(iconHtml: string): string {
  return `<span class="row-icon" aria-hidden="true">${iconHtml}</span>`;
}

/** The header of every page below a tab: a way back, and where you are. */
export function renderPageHeader(title: string, back: Attributes, endHtml = ""): string {
  return `
    <header class="page-header">
      ${renderIconButton("Back", ICONS.chevronLeft, back)}
      <h1>${escapeHtml(title)}</h1>
      <span class="page-header-end">${endHtml}</span>
    </header>
  `;
}

export function renderSummaryRow(
  label: string,
  value: string,
  options: { monospace?: boolean; title?: string; tone?: string } = {}
): string {
  return `
    <div class="s-row${options.tone ? ` s-row-${options.tone}` : ""}">
      <span class="s-row-key">${escapeHtml(label)}</span>
      <span class="s-row-val${options.monospace ? " mono" : ""}" title="${escapeAttribute(options.title ?? value)}">${escapeHtml(value)}</span>
    </div>
  `;
}

export function renderCard(title: string, bodyHtml: string, className = ""): string {
  return `
    <section class="${`s-card ${className}`.trim()}">
      ${title ? `<h2 class="s-card-title">${escapeHtml(title)}</h2>` : ""}
      ${bodyHtml}
    </section>
  `;
}

export function renderFeeCard(value: string, budget?: string): string {
  const maximum = budget ? renderSummaryRow("Budget", budget) : "";
  return renderCard("Transaction fee", renderSummaryRow("Chi", value) + maximum, "transaction-fee-card");
}

/** Execution cost for the simulated call, then what the sender must reserve. */
export function renderEstimatedFee(estimate: WalletFeeEstimate): string {
  const { estimated, estimatedFee, feePolicy, supply } = estimate;
  const chi = formatNumber(estimated);
  if (!feePolicy || estimatedFee == null) return renderFeeCard(`${chi} (fee unavailable)`);
  const prefix = feePolicy.txFeeMode === "paid_metered" ? "~" : "";
  const fee = `${chi} (${prefix}${formatXianFee(estimatedFee)})`;
  const budget = formatChiWithXianCost(supply, feePolicy);
  return renderFeeCard(fee, budget && budget !== fee ? budget : undefined);
}

/** The first action dismisses the dialog: Escape and a click beside it do the same. */
export interface DialogAction {
  label: string;
  className?: string;
  attributes: Attributes;
}

export function renderDialog(dialog: {
  id: string;
  title: string;
  copy: string;
  iconHtml?: string;
  value?: string;
  bodyHtml?: string;
  actions: DialogAction[];
}): string {
  return `
    <div class="app-dialog-backdrop" role="presentation">
      <div class="app-dialog" role="dialog" aria-modal="true" aria-labelledby="${dialog.id}">
        <div class="app-dialog-icon" aria-hidden="true">${dialog.iconHtml ?? ICONS.alertTriangle}</div>
        <h2 id="${dialog.id}" class="app-dialog-title">${escapeHtml(dialog.title)}</h2>
        <p class="app-dialog-copy">${escapeHtml(dialog.copy)}</p>
        ${dialog.value ? `<div class="app-dialog-value mono">${escapeHtml(dialog.value)}</div>` : ""}
        ${dialog.bodyHtml ?? ""}
        <div class="app-dialog-actions">
          ${dialog.actions
            .map((action, index) => `<button type="button" class="${`button ${action.className ?? ""}`.trim()}" ${renderAttributes({ ...action.attributes, "data-dismiss": index === 0 })}>${escapeHtml(action.label)}</button>`)
            .join("")}
        </div>
      </div>
    </div>
  `;
}

/** A list that slides over the page to pick one entry from. */
export function renderSheet(sheet: { id: string; title: string; note?: string; leadHtml?: string; bodyHtml: string; close: Attributes }): string {
  return `
    <div class="app-dialog-backdrop is-sheet" role="presentation">
      <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="${sheet.id}">
        <header class="sheet-head">
          ${sheet.leadHtml ?? ""}
          <div class="row-text">
            <h2 id="${sheet.id}">${escapeHtml(sheet.title)}</h2>
            ${sheet.note ? `<span class="row-note">${escapeHtml(sheet.note)}</span>` : ""}
          </div>
          ${renderIconButton("Close", ICONS.close, { ...sheet.close, "data-dismiss": true })}
        </header>
        <div class="sheet-body">${sheet.bodyHtml}</div>
      </div>
    </div>
  `;
}
