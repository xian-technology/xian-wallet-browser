import { ACCOUNT_TEXT, stakeAmountText, upgradeNotice, type FiatCurrency, type NamedAccount } from "@xian-tech/client";
import type { ApprovalView, WalletUpgrade } from "@xian-tech/wallet-core";
import { truncateAddress } from "@xian-tech/wallet-core";

import { MARK } from "../shared/brand";
import { escapeAttribute, escapeHtml, formatBalance, generateQrSvg, safeOriginLabel } from "../shared/format";
import { ICONS } from "../shared/icons";
import type { PopupRuntimeState } from "../shared/messages";
import { ACCOUNT_FILE_PAGE, NO_ADDRESS } from "./shell-view";
import { renderEmpty, renderGroup, renderPageHeader, renderRow, rowIcon, type Attributes } from "../shared/ui";
import {
  assetRawBalance,
  assetSubline,
  assetSymbol,
  isAssetHiddenOnActiveNetwork,
  isAssetUnavailableOnActiveNetwork,
  renderTokenIcon,
  unavailableAssetLabel,
  visibleDetectedAssets,
  visibleWatchedAssets,
  type DisplayedAsset
} from "./assets";

const PROTECT_PAGE = "protect.html";

export interface HomeModel {
  state: PopupRuntimeState;
  balancesLoading: boolean;
  /** Whether the balance moved since the page was last drawn. */
  balanceChanged: boolean;
  phraseUnsaved: boolean;
  /** The wallet was made for the account of a file that is not open yet. */
  accountFileWaits: boolean;
  /** Stake that is free and not in the wallet yet, in XIAN; null for none, or while it is unknown. */
  stakeToFetch: string | null;
  /** Where an old account stands on its way to new keys; null until the network answered. */
  upgrade: WalletUpgrade | null;
  /** The name on the chain of an account, if one was looked up. */
  profile?: NamedAccount | null;
  /** What the balance can be shown in, and the amount while it is; null shows XIAN. */
  currency: FiatCurrency;
  fiat: string | null;
  swap: { status: "unknown" | "checking" | "available" | "unavailable"; reason: string | null };
}

/** An amount whose whole coins carry the weight and whose fraction steps back. */
export function renderAmount(text: string): string {
  const [whole, fraction] = text.split(".");
  return `${escapeHtml(whole)}${fraction ? `<span class="amount-fraction">.${escapeHtml(fraction)}</span>` : ""}`;
}

export function renderBalance(asset: DisplayedAsset, state: PopupRuntimeState, loading: boolean): string {
  return loading
    ? `<span class="skeleton">0,000.00</span>`
    : renderAmount(formatBalance(assetRawBalance(asset, state), asset.decimals));
}

function renderHero({ state, balancesLoading, balanceChanged, profile, fiat, currency }: HomeModel): string {
  const xian = state.watchedAssets.find((asset) => asset.contract === "currency") ?? { contract: "currency", decimals: 8 };
  const raw = assetRawBalance(xian, state);
  const look = [balanceChanged && "is-changed", !raw && !balancesLoading && "is-unknown"].filter(Boolean);
  const text = fiat ?? formatBalance(raw, xian.decimals);
  const accountName = profile?.account === state.publicKey ? profile?.name : null;
  return `
    <section class="hero">
      <span class="watermark" aria-hidden="true">${MARK}</span>
      <button type="button" class="${["hero-balance", ...look].join(" ")}" style="--length: ${balancesLoading ? 8 : text.length}" data-toggle-currency title="Show it in ${fiat ? "XIAN" : currency}">${balancesLoading ? renderBalance(xian, state, true) : renderAmount(text)}<span class="hero-unit">${fiat ? currency : "XIAN"}</span></button>
      ${state.publicKey ? `<button type="button" class="chip" data-copy-address title="Copy address">${accountName ? `<strong>${escapeHtml(accountName)}</strong>` : ""}<span class="mono">${escapeHtml(truncateAddress(state.publicKey))}</span>${ICONS.copy}</button>` : ""}
    </section>
  `;
}

function renderActions({ swap }: HomeModel): string {
  const action = (attributes: string, icon: string, label: string, tag = "button") =>
    `<${tag} class="action-tile" ${attributes}>${icon}<span>${label}</span></${tag}>`;
  const canSwap = swap.status === "available";
  const checking = swap.status === "checking" || swap.status === "unknown";
  const swapHint = checking ? "Checking for a DEX" : swap.reason ?? "There is no DEX on this network yet";
  return `
    <div class="actions">
      ${action('type="button" data-go-send', ICONS.arrowUp, "Send")}
      ${action('type="button" data-show-receive', ICONS.arrowDown, "Receive")}
      ${action(canSwap ? 'type="button" data-go-trade' : `type="button" disabled title="${escapeAttribute(swapHint)}"`, ICONS.repeat, "Swap")}
      ${action('href="private-payments.html" target="_blank" rel="noopener" title="Private XIAN"', ICONS.veil, "Private", "a")}
    </div>
  `;
}

function renderPendingApproval(approval: ApprovalView): string {
  return renderRow({
    title: approval.title,
    note: safeOriginLabel(approval.origin),
    leadHtml: rowIcon(ICONS.pencil),
    endHtml: `<span class="pill pill-seal">Review</span>`,
    attributes: { "data-open-approval": approval.id }
  });
}

const NETWORK_NOTICES: Record<PopupRuntimeState["networkStatus"], { title: string; note: string } | null> = {
  ready: null,
  unconfigured: { title: "Chain ID needed", note: "Edit this network and enter the expected chain ID before signing." },
  unreachable: { title: "The network cannot be reached", note: "Balances may be out of date." },
  mismatch: { title: "This node runs a different chain", note: "Check the network before you approve anything." }
};

function renderUpgradeNotice(upgrade: WalletUpgrade): string {
  const notice = upgradeNotice(upgrade);
  return notice ? renderRow({
    title: notice.title,
    note: notice.note,
    tag: "a",
    className: upgrade.state === "open" ? "row-seal" : "",
    leadHtml: rowIcon(ICONS.shieldCheck),
    endHtml: ICONS.chevronRight,
    attributes: { href: PROTECT_PAGE }
  }) : "";
}

/** Why there is no address yet, and what to do about it: wait, or make a new account. */
function missingAddress(state: PopupRuntimeState): { title: string; text: string; button: string } | null {
  if (!state.missingAddress) return null;
  return state.missingAddress === ACCOUNT_TEXT.none
    ? { title: NO_ADDRESS, text: state.missingAddress, button: `<button type="button" class="button" data-add-account-prompt>Add account</button>` }
    : { title: "Waiting for the network", text: state.missingAddress, button: `<button type="button" class="button secondary" data-refresh>Try again</button>` };
}

/** The way to the page with the next step, or nothing if the holder can only wait. */
function upgradeButton({ state }: WalletUpgrade): string {
  const label = state === "open" ? "Protect your account" : state === "replaced" || state === "elsewhere" ? "Open the backup file" : null;
  return label ? `<a class="button" href="${PROTECT_PAGE}" target="_blank" rel="noopener">${label}</a>` : "";
}

/** Right after a wallet was brought back: what its account needs before it can send, or null. */
export function renderNextStep(upgrade: WalletUpgrade | null): string | null {
  const notice = upgrade && upgradeNotice(upgrade);
  return notice && `
    <div class="page">
      ${renderEmpty(ICONS.shieldCheck, notice.title, notice.text, `
        ${upgradeButton(upgrade)}
        <button type="button" class="button quiet" data-next-step-later>${upgradeButton(upgrade) ? "Later" : "Go on"}</button>`)}
    </div>
  `;
}

/** In place of a page whose purpose the account can't serve now: why, and the one way on. */
export function renderNotReady(title: string, back: Attributes, state: PopupRuntimeState, upgrade: WalletUpgrade | null): string | null {
  const missing = missingAddress(state);
  if (missing) {
    return `<div class="page">${renderPageHeader(title, back)}${renderEmpty(ICONS.wallet, missing.title, missing.text, missing.button)}</div>`;
  }
  const notice = upgrade && upgradeNotice(upgrade);
  return notice && `
    <div class="page">
      ${renderPageHeader(title, back)}
      ${renderEmpty(ICONS.shieldCheck, notice.title, notice.text, upgradeButton(upgrade))}
    </div>
  `;
}

/** Nothing here and nothing in the way of a first payment. */
function awaitsXian(state: PopupRuntimeState, upgrade: WalletUpgrade | null): boolean {
  return Boolean(state.publicKey) && state.networkStatus === "ready" && Number(state.assetBalances.currency ?? NaN) === 0 && !(upgrade && upgradeNotice(upgrade));
}

function renderNotices({ state, phraseUnsaved, accountFileWaits, stakeToFetch, upgrade }: HomeModel): string {
  const network = NETWORK_NOTICES[state.networkStatus];
  const missing = missingAddress(state);
  const rows = [
    missing && renderEmpty(ICONS.wallet, missing.title, missing.text, missing.button),
    state.nodeWarning && renderRow({
      title: "This node gives odd answers",
      note: state.nodeWarning,
      leadHtml: rowIcon(ICONS.alertTriangle),
      endHtml: ICONS.chevronRight,
      attributes: { "data-open-networks": true }
    }),
    upgrade && renderUpgradeNotice(upgrade),
    network && renderRow({
      ...network,
      leadHtml: rowIcon(ICONS.alertTriangle),
      endHtml: ICONS.chevronRight,
      attributes: { "data-open-networks": true }
    }),
    stakeToFetch && renderRow({
      title: `${stakeAmountText(stakeToFetch)} XIAN are free`,
      note: "You took this stake out. Move it to your wallet.",
      className: "row-seal",
      leadHtml: rowIcon(ICONS.zap),
      endHtml: ICONS.chevronRight,
      attributes: { "data-settings-page": "staking" }
    }),
    accountFileWaits && renderRow({
      title: "Open your account file",
      note: "It brings your account into this wallet.",
      tag: "a",
      className: "row-seal",
      leadHtml: rowIcon(ICONS.fileLock),
      endHtml: ICONS.chevronRight,
      attributes: { href: ACCOUNT_FILE_PAGE }
    }),
    awaitsXian(state, upgrade) && !accountFileWaits && renderRow({
      title: "Get XIAN",
      note: "Share your address with whoever sends it.",
      leadHtml: rowIcon(ICONS.arrowDown),
      endHtml: ICONS.chevronRight,
      attributes: { "data-show-receive": true }
    }),
    phraseUnsaved && renderRow({
      title: "Save your recovery phrase",
      note: "You need it if you lose this device.",
      leadHtml: rowIcon(ICONS.list),
      endHtml: ICONS.chevronRight,
      attributes: { "data-settings-page": "phrase" }
    })
  ].filter(Boolean);
  return rows.length > 0 ? `<div class="notices">${renderGroup(rows.join(""))}</div>` : "";
}

export function renderAssetRow(asset: DisplayedAsset, state: PopupRuntimeState, loading: boolean): string {
  const symbol = assetSymbol(asset);
  return renderRow({
    title: symbol,
    note: assetSubline(asset),
    leadHtml: renderTokenIcon({ contract: asset.contract, symbol, icon: asset.icon, tracked: true }),
    endHtml: `
      <span class="row-amount">
        <span class="row-amount-main">${renderBalance(asset, state, loading)}</span>
      </span>`,
    attributes: { "data-select-token": asset.contract }
  });
}

export function renderHome(model: HomeModel): string {
  const { state } = model;
  const pending = state.pendingApprovals.map(renderPendingApproval).join("");
  const assets = visibleWatchedAssets(state);
  const found = visibleDetectedAssets(state).length;
  const foundRow = found > 0
    ? renderRow({
        title: `${found} ${found === 1 ? "token" : "tokens"} found`,
        note: "Sent to you, not in your list",
        leadHtml: rowIcon(ICONS.sparkles),
        endHtml: ICONS.chevronRight,
        attributes: { "data-toggle-manage-assets": true }
      })
    : "";
  return `
    <div class="page home">
      ${renderHero(model)}
      ${renderActions(model)}
      ${pending ? `<div class="waiting">${renderGroup(pending, "Pending requests")}</div>` : ""}
      ${renderNotices(model)}
      ${renderGroup(
        assets.length > 0
          ? assets.map((asset) => renderAssetRow(asset, state, model.balancesLoading)).join("") + foundRow
          : renderEmpty(ICONS.layers, "No assets here", "Every asset is hidden or missing on this network.") + foundRow,
        "Assets",
        `<button type="button" class="text-button" data-toggle-manage-assets>Manage</button>`
      )}
    </div>
  `;
}

function renderManagedAsset(asset: PopupRuntimeState["watchedAssets"][number], state: PopupRuntimeState): string {
  const symbol = assetSymbol(asset);
  const missing = isAssetUnavailableOnActiveNetwork(state, asset);
  const shown = !missing && !isAssetHiddenOnActiveNetwork(state, asset);
  const toggle = renderRow({
    title: symbol,
    note: missing ? unavailableAssetLabel(state) : assetSubline(asset),
    leadHtml: renderTokenIcon({ contract: asset.contract, symbol, icon: asset.icon, tracked: true, size: 30 }),
    endHtml: `<span class="switch" aria-hidden="true"></span>`,
    attributes: {
      role: "switch",
      "data-toggle-hide": asset.contract,
      "aria-checked": String(shown),
      disabled: missing
    }
  });
  return `
    <div class="row-split manage-row" draggable="true" data-drag-contract="${escapeAttribute(asset.contract)}">
      <span class="drag-handle" aria-hidden="true">${ICONS.grip}</span>
      ${toggle}
    </div>
  `;
}

function renderFoundAsset(asset: DisplayedAsset, state: PopupRuntimeState): string {
  const symbol = assetSymbol(asset);
  return renderRow({
    title: symbol,
    note: assetSubline(asset),
    leadHtml: renderTokenIcon({ contract: asset.contract, symbol, icon: asset.icon, tracked: false, size: 30 }),
    value: formatBalance(assetRawBalance(asset, state), asset.decimals),
    attributes: { "data-select-token": asset.contract },
    actionsHtml: `<button type="button" class="button small secondary" data-track-asset="${escapeAttribute(asset.contract)}">Add</button>`
  });
}

export function renderManageAssets(state: PopupRuntimeState): string {
  const assets = [...state.watchedAssets].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const found = visibleDetectedAssets(state);
  return `
    <div class="page">
      ${renderPageHeader("Manage assets", { "data-toggle-manage-assets": true })}
      <form id="add-token-form" class="field-row">
        <label>
          Add a token
          <input id="add-token-input" class="mono" placeholder="Contract name" autocomplete="off" autocapitalize="off" spellcheck="false" required />
        </label>
        <button type="submit" class="button secondary" data-add-token>Add</button>
      </form>
      ${found.length > 0
        ? renderGroup(found.map((asset) => renderFoundAsset(asset, state)).join(""), "Found on your address") +
          `<p class="hint">Anyone can send you a token with any name. Add only those you expect.</p>`
        : ""}
      <div id="manage-asset-list">${renderGroup(assets.map((asset) => renderManagedAsset(asset, state)).join(""), "Your assets")}</div>
      <p class="hint">Drag to reorder. The switch shows or hides an asset on this network.</p>
    </div>
  `;
}

/** What to know before sharing the address, if anything. */
export const addressNote = ({ addressUnchecked, networkStatus }: Pick<PopupRuntimeState, "addressUnchecked" | "networkStatus">): string | null =>
  addressUnchecked ? ACCOUNT_TEXT.unchecked : networkStatus === "unreachable" ? ACCOUNT_TEXT.unreachable : null;

/** The address in groups of four, so it can be compared by eye. */
export function renderAddress(address: string): string {
  const groups = address.match(/.{1,4}/g) ?? [];
  return `<div class="address mono">${groups.map((group) => `<span>${escapeHtml(group)}</span>`).join("")}</div>`;
}

export function renderReceive(address: string, profile: NamedAccount | null, note: string | null): string {
  const name = profile?.account === address ? profile.name : null;
  return `
    <div class="page">
      ${renderPageHeader("Receive", { "data-close-receive": true })}
      <div class="receive">
        <div class="qr-frame">${generateQrSvg(address)}</div>
        <h2>Your Xian address</h2>
        ${renderAddress(address)}
      </div>
      ${note ? `<div class="banner banner-warning">${escapeHtml(note)}</div>` : ""}
      ${renderGroup(
        renderRow({
          title: name ?? "Get paid by name",
          note: name ? "Others can pay you by this name" : "Instead of by your address",
          leadHtml: rowIcon(ICONS.tag),
          endHtml: ICONS.chevronRight,
          attributes: { "data-settings-page": "names" }
        }) +
        renderRow({
          title: "Receive privately",
          note: "With an invoice you use once",
          tag: "a",
          leadHtml: rowIcon(ICONS.veil),
          endHtml: ICONS.externalLink,
          attributes: { href: "private-payments.html#receive" }
        })
      )}
      <footer class="page-actions">
        <button type="button" class="button" data-copy-address>${ICONS.copy} Copy address</button>
      </footer>
    </div>
  `;
}
