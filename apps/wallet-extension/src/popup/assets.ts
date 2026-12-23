import { fixedValueText } from "@xian-tech/client";
import type {
  PopupState,
  WalletDetectedAsset
} from "@xian-tech/wallet-core";

import { renderSeal } from "../shared/brand";
import type { PopupRuntimeState } from "../shared/messages";
import { escapeAttribute, escapeHtml } from "../shared/format";

export type DisplayedAsset =
  | PopupState["watchedAssets"][number]
  | WalletDetectedAsset;

/** Muted inks with white letters on them; saturated red is left to the seal. */
const ASSET_INKS = [
  "#3f5a7a", "#5d4a78", "#7a4a5e", "#8a5638", "#6f6330", "#4c6b3f", "#2f6b62", "#35627d", "#54546a", "#6b5a4c"
];

export function assetColor(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = key.charCodeAt(i) + ((hash << 5) - hash);
  }
  return ASSET_INKS[Math.abs(hash) % ASSET_INKS.length]!;
}

export function assetSymbol(asset: { contract: string; symbol?: string | null }): string {
  return asset.symbol ?? asset.contract.slice(0, 6);
}

/**
 * The image source for a token icon, or null for the letter placeholder.
 * On-chain SVG is shown inline (an <img> SVG cannot fetch anything). A remote
 * logo is a URL the token's issuer chose, so it is loaded only for a token the
 * user tracks, and only over https (or as a data: image), as the extension CSP
 * also enforces.
 */
export function tokenIconSource(icon: string | null | undefined, tracked: boolean): string | null {
  const trimmed = typeof icon === "string" ? icon.trim() : "";
  if (/^<svg[\s>]/i.test(trimmed) || /^<\?xml/i.test(trimmed)) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`;
  }
  return tracked && /^(https:\/\/|data:image\/)/i.test(trimmed) ? trimmed : null;
}

/** The asset's name next to its contract: names and symbols are free text any token can copy. */
export function assetSubline(asset: { contract: string; name?: string | null }): string {
  const name = asset.name?.trim();
  return name && name !== asset.contract ? `${name} · ${asset.contract}` : asset.contract;
}

export function renderTokenIcon(token: {
  contract: string;
  symbol: string;
  icon?: string | null;
  /** Whether the user tracks this asset; untracked assets get no remote logo. */
  tracked: boolean;
  size?: number;
}): string {
  const size = token.size ?? 36;
  const box = `width: ${size}px; height: ${size}px`;
  if (token.contract === "currency") {
    return `<span class="token-icon" style="${box}">${renderSeal()}</span>`;
  }
  const letter = escapeHtml((token.symbol || token.contract).charAt(0).toUpperCase());
  const color = `font-size: ${Math.round(size * 0.42)}px; --token-ink: ${assetColor(token.contract)}`;
  const src = tokenIconSource(token.icon, token.tracked);
  if (!src) {
    return `
    <span class="token-icon" style="${box}; ${color}">
      ${letter}
    </span>
    `;
  }
  return `
    <span class="token-icon has-image" style="${box}; ${color}" data-token-icon-frame>
      <img data-token-icon-image src="${escapeAttribute(src)}" alt="" width="${size}" height="${size}" />
      <span hidden>${letter}</span>
    </span>
  `;
}

export function isDetectedAsset(
  asset: DisplayedAsset
): asset is WalletDetectedAsset {
  return "tracked" in asset;
}

export function visibleDetectedAssets(
  state: PopupRuntimeState
): WalletDetectedAsset[] {
  return state.detectedAssets.filter((asset) => !asset.tracked);
}

export function activeAssetNetworkState(
  state: PopupRuntimeState,
  contract: string
) {
  const networkId = state.activeNetworkId ?? "";
  return state.assetNetworkStates?.[networkId]?.[contract];
}

export function isAssetUnavailableOnActiveNetwork(
  state: PopupRuntimeState,
  asset: PopupState["watchedAssets"][number]
): boolean {
  if (asset.contract === "currency") {
    return false;
  }
  return activeAssetNetworkState(state, asset.contract)?.status === "not_found";
}

export function isAssetHiddenOnActiveNetwork(
  state: PopupRuntimeState,
  asset: PopupState["watchedAssets"][number]
): boolean {
  return (
    activeAssetNetworkState(state, asset.contract)?.hidden ??
    asset.hidden === true
  );
}

export function visibleWatchedAssets(
  state: PopupRuntimeState
): PopupState["watchedAssets"] {
  return [...state.watchedAssets]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .filter(
      (asset) =>
        !isAssetHiddenOnActiveNetwork(state, asset) &&
        !isAssetUnavailableOnActiveNetwork(state, asset)
    );
}

export function hiddenAssetCount(state: PopupRuntimeState): number {
  return state.watchedAssets.filter((asset) =>
    isAssetHiddenOnActiveNetwork(state, asset)
  ).length;
}

export function unavailableAssetCount(state: PopupRuntimeState): number {
  return state.watchedAssets.filter((asset) =>
    isAssetUnavailableOnActiveNetwork(state, asset)
  ).length;
}

export function unavailableAssetLabel(state: PopupRuntimeState): string {
  return state.activeNetworkName
    ? `Unavailable on ${state.activeNetworkName}`
    : "Unavailable on this network";
}

export function findDisplayedAsset(
  state: PopupRuntimeState,
  contract: string
): DisplayedAsset | null {
  return (
    state.watchedAssets.find((asset) => asset.contract === contract) ??
    state.detectedAssets.find((asset) => asset.contract === contract) ??
    null
  );
}

export function assetRawBalance(
  asset: DisplayedAsset,
  state: PopupRuntimeState
): string | null {
  const trackedBalance = state.assetBalances[asset.contract];
  if (trackedBalance != null) {
    return trackedBalance;
  }
  return isDetectedAsset(asset) ? asset.balance : null;
}

export function visibleAssetContracts(state: PopupRuntimeState): string[] {
  const contracts = new Set(
    visibleWatchedAssets(state).map((asset) => asset.contract)
  );
  for (const asset of visibleDetectedAssets(state)) {
    contracts.add(asset.contract);
  }
  return [...contracts];
}

export function balanceStateKey(contract: string, address: string): string {
  return `${contract}.balances:${address}`;
}

export function normalizeLiveBalance(value: unknown): string | null {
  if (value == null) {
    return null;
  }
  const decimal = fixedValueText(value);
  if (decimal !== undefined) return decimal;
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
