import { formatNumber } from "@xian-tech/wallet-core";

import { escapeAttribute, escapeHtml, truncateHash } from "../shared/format";
import { renderCard, renderGroup, renderPageHeader, renderRow, renderSummaryRow, rowIcon } from "../shared/ui";
import {
  activityStatusLabel,
  activityTxTimestampMillis,
  failedActivityMessage
} from "./activity";
import {
  activityKwargs,
  classifyTx,
  formatTxAmount,
  formatTxArgValue,
  formatTxTimestamp,
  type ActivityTx,
  type TxCategory
} from "./tx-classify";

type Kwargs = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The base token has no contract name anyone knows it by. */
const tokenName = (contract: string): string => (contract === "currency" ? "XIAN" : contract);

/** The day a transaction belongs to, as a heading in the list. */
export function activityDay(tx: ActivityTx, now = Date.now()): string {
  const time = activityTxTimestampMillis(tx);
  if (time <= 0) {
    return "Earlier";
  }
  const day = new Date(time);
  const daysAgo = (days: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() - days);
    return date.toDateString();
  };
  if (day.toDateString() === daysAgo(0)) return "Today";
  if (day.toDateString() === daysAgo(1)) return "Yesterday";
  return day.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
}

function transferSubtitle(tx: ActivityTx, kwargs: Kwargs, preposition: string): string {
  const amount = formatTxAmount(kwargs.amount);
  const to = text(kwargs.to);
  return amount ? `${amount} ${tokenName(tx.contract)}${to ? ` ${preposition} ${truncateHash(to, 6, 4)}` : ""}` : "";
}

/** The DEX names the pools a swap passes, by number; the call does not name the token that comes out. */
const routeOf = (kwargs: Kwargs): string =>
  Array.isArray(kwargs.path) ? kwargs.path.map((pool) => `Pool ${formatTxArgValue(pool)}`).join(" → ") : "";

const amountIn = (kwargs: Kwargs) => `${formatTxAmount(kwargs.amountIn) ?? ""} ${tokenName(text(kwargs.src))}`.trim();
const swapSubtitle = (_tx: ActivityTx, kwargs: Kwargs) => amountIn(kwargs);
const pairSubtitle = (_tx: ActivityTx, kwargs: Kwargs) =>
  text(kwargs.tokenA) && text(kwargs.tokenB) ? `${tokenName(text(kwargs.tokenA))} / ${tokenName(text(kwargs.tokenB))}` : "";
const sendSubtitle = (tx: ActivityTx, kwargs: Kwargs) => transferSubtitle(tx, kwargs, "to");

const SUBTITLES: Partial<Record<TxCategory, (tx: ActivityTx, kwargs: Kwargs) => string>> = {
  send: sendSubtitle,
  receive: sendSubtitle,
  approve: (tx, kwargs) => transferSubtitle(tx, kwargs, "for"),
  swap: swapSubtitle,
  add_liquidity: pairSubtitle,
  remove_liquidity: pairSubtitle,
  create_token: (_tx, kwargs) => text(kwargs.token_symbol) || text(kwargs.token_name)
};

export function activitySubtitle(tx: ActivityTx): string {
  return SUBTITLES[classifyTx(tx).category]?.(tx, activityKwargs(tx)) || `${tx.contract}.${tx.function}`;
}

const STATUS_TONES: Record<ReturnType<typeof activityStatusLabel>, "danger" | "warning" | "success"> = {
  Failed: "danger",
  Pending: "warning",
  Accepted: "warning",
  Finalized: "success",
  Success: "success"
};

function statusPill(tx: ActivityTx): string {
  const status = activityStatusLabel(tx);
  return `<span class="pill pill-${STATUS_TONES[status]}">${status}</span>`;
}

const isDone = (tx: ActivityTx): boolean => STATUS_TONES[activityStatusLabel(tx)] === "success";

function renderActivityRow(tx: ActivityTx): string {
  const { label, icon } = classifyTx(tx);
  const time = activityTxTimestampMillis(tx);
  return renderRow({
    title: label,
    note: tx.chainUnknown ? `Chain unknown · ${activitySubtitle(tx)}` : activitySubtitle(tx),
    leadHtml: rowIcon(icon),
    value: time > 0 ? new Date(time).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : undefined,
    // Only what is not simply done gets a mark in the list.
    endHtml: isDone(tx) ? "" : statusPill(tx),
    attributes: { "data-select-tx": tx.tx_hash }
  });
}

/** Transactions come sorted, newest first. */
export function renderActivityList(txs: ActivityTx[], now = Date.now()): string {
  const days = new Map<string, ActivityTx[]>();
  for (const tx of txs) {
    const day = activityDay(tx, now);
    days.set(day, [...(days.get(day) ?? []), tx]);
  }
  return [...days].map(([day, entries]) => renderGroup(entries.map(renderActivityRow).join(""), day)).join("");
}

interface DetailRow {
  label: string;
  value: string | null | undefined;
  address?: boolean;
}

function transferRows(tx: ActivityTx, kwargs: Kwargs): DetailRow[] {
  return [
    { label: "Amount", value: amountOf(tx, kwargs) },
    { label: "From", value: tx.sender, address: true },
    { label: "To", value: text(kwargs.to), address: true },
    { label: "On behalf of", value: text(kwargs.main_account), address: true }
  ];
}

function amountOf(tx: ActivityTx, kwargs: Kwargs): string | null {
  const amount = formatTxAmount(kwargs.amount);
  return amount && `${amount} ${tokenName(tx.contract)}`;
}

function swapRows(_tx: ActivityTx, kwargs: Kwargs): DetailRow[] {
  return [
    { label: "Amount in", value: amountIn(kwargs) },
    { label: "Least received", value: formatTxAmount(kwargs.amountOutMin) },
    { label: "Route", value: routeOf(kwargs) },
    { label: "Recipient", value: text(kwargs.to), address: true }
  ];
}

function poolRows(tx: ActivityTx, kwargs: Kwargs): DetailRow[] {
  return [
    { label: "Pair", value: pairSubtitle(tx, kwargs) },
    { label: "Amount A", value: formatTxAmount(kwargs.amountADesired ?? kwargs.amountA) },
    { label: "Amount B", value: formatTxAmount(kwargs.amountBDesired ?? kwargs.amountB) },
    { label: "Liquidity", value: formatTxAmount(kwargs.liquidity) }
  ];
}

const TRANSFER_ARGS = ["amount", "to", "main_account"];
const SWAP_ARGS = ["amountIn", "amountOutMin", "src", "path", "to"];
const swap = { rows: swapRows, args: SWAP_ARGS };
const transfer = { rows: transferRows, args: TRANSFER_ARGS };

/** The rows that explain each kind of call, and the arguments they already cover. */
const DETAILS: Record<TxCategory, { rows: (tx: ActivityTx, kwargs: Kwargs) => DetailRow[]; args: string[] }> = {
  send: transfer,
  receive: transfer,
  approve: {
    rows: (tx, kwargs) => [
      { label: "Amount", value: amountOf(tx, kwargs) },
      { label: "Spender", value: text(kwargs.to), address: true },
      { label: "Owner", value: tx.sender, address: true }
    ],
    args: ["amount", "to"]
  },
  swap,
  add_liquidity: {
    rows: poolRows,
    args: ["tokenA", "tokenB", "amountADesired", "amountBDesired", "amountA", "amountB", "amountAMin", "amountBMin", "to", "deadline", "feeBps"]
  },
  remove_liquidity: {
    rows: poolRows,
    args: ["tokenA", "tokenB", "liquidity", "amountAMin", "amountBMin", "to", "deadline"]
  },
  create_token: {
    rows: (_tx, kwargs) => [
      { label: "Name", value: text(kwargs.token_name) },
      { label: "Symbol", value: text(kwargs.token_symbol) },
      { label: "Contract", value: text(kwargs.token_contract) },
      { label: "Initial supply", value: formatTxAmount(kwargs.initial_supply) }
    ],
    args: ["token_contract", "token_name", "token_symbol", "initial_supply", "token_logo_url", "token_logo_svg", "token_website", "initial_holder", "operator_address"]
  },
  private_pool: { rows: (tx) => [{ label: "Public fee payer", value: tx.sender, address: true }], args: ["record"] },
  contract: { rows: () => [], args: [] }
};

function renderExplorerRow(label: string, value: string, href: string | null): string {
  const short = escapeHtml(truncateHash(value, 8, 6));
  return `
    <div class="s-row">
      <span class="s-row-key">${escapeHtml(label)}</span>
      <span class="s-row-val mono" title="${escapeAttribute(value)}">${href ? `<a href="${escapeAttribute(href)}" target="_blank" rel="noopener">${short}</a>` : short}</span>
    </div>
  `;
}

function failureText(tx: ActivityTx, category: TxCategory): string | null {
  if (category !== "private_pool") {
    return failedActivityMessage(tx);
  }
  return activityStatusLabel(tx) === "Failed"
    ? "The private pool transaction failed. The public receipt identifies this attempt."
    : null;
}

function receiptRows(tx: ActivityTx): DetailRow[] {
  const chi = tx.chi_used == null ? null : Number(tx.chi_used);
  return [
    { label: "Call", value: `${tx.contract}.${tx.function}` },
    { label: "Block", value: tx.block_height == null ? null : String(tx.block_height) },
    { label: "Chi used", value: chi === null || Number.isNaN(chi) ? null : formatNumber(chi) },
    { label: "Time", value: formatTxTimestamp(tx.created_at ?? tx.block_time) }
  ];
}

export function renderTxDetail(tx: ActivityTx, dashboardUrl: string | undefined): string {
  const { category, label, icon } = classifyTx(tx);
  const kwargs = activityKwargs(tx);
  const explorer = dashboardUrl && !tx.chainUnknown ? `${dashboardUrl.replace(/\/+$/, "")}/explorer` : null;
  const renderRows = (rows: DetailRow[]) =>
    rows
      .map(({ label: key, value, address }) => {
        if (!value) return "";
        return address
          ? renderExplorerRow(key, value, explorer && `${explorer}/address/${value}`)
          : renderSummaryRow(key, value);
      })
      .join("");
  const details = DETAILS[category];
  const others = Object.entries(kwargs)
    .filter(([key]) => !details.args.includes(key))
    .map(([key, value]) => renderSummaryRow(key, formatTxArgValue(value), { monospace: true }))
    .join("");
  const failure = failureText(tx, category);
  const summary = renderRows(details.rows(tx, kwargs));

  return `
    <div class="page">
      ${renderPageHeader("Transaction", { "data-close-tx-detail": true })}
      <div class="statement">
        <span class="statement-icon" aria-hidden="true">${icon}</span>
        <strong>${escapeHtml(label)}</strong>
        ${statusPill(tx)}
      </div>
      ${tx.chainUnknown ? '<div class="banner banner-warning">This older entry has no saved chain ID.</div>' : ""}
      ${failure ? `<div class="banner banner-danger">${escapeHtml(failure)}</div>` : ""}
      ${summary ? renderCard("", summary) : ""}
      ${others ? renderCard("Other arguments", others) : ""}
      ${renderCard(
        "Receipt",
        renderExplorerRow("Hash", tx.tx_hash, explorer && `${explorer}/tx/${encodeURIComponent(tx.tx_hash)}`) +
          renderRows(receiptRows(tx))
      )}
    </div>
  `;
}
