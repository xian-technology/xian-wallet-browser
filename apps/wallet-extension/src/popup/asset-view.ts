import type { PopupRuntimeState } from "../shared/messages";
import { escapeAttribute, escapeHtml } from "../shared/format";
import { ICONS } from "../shared/icons";
import { renderCard, renderGroup, renderPageHeader, renderRow, renderSummaryRow, rowIcon } from "../shared/ui";
import { assetSubline, assetSymbol, renderTokenIcon, type DisplayedAsset } from "./assets";
import { renderBalance } from "./home-view";

export type AssetMetadata =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "loaded"; name: string | null; symbol: string | null; logoUrl: string | null; logoSvg: string | null };

export interface AssetModel {
  state: PopupRuntimeState;
  asset: DisplayedAsset;
  tracked: boolean;
  balancesLoading: boolean;
  metadata: AssetMetadata;
}

function renderMetadata(metadata: AssetMetadata): string {
  switch (metadata.status) {
    case "loading":
      return `<div class="s-row"><span class="skeleton">Reading the contract</span></div>`;
    case "unavailable":
      return `<p class="muted">The contract's own name and symbol could not be read.</p>`;
    case "loaded":
      return (
        renderSummaryRow("Name", metadata.name ?? "—") +
        renderSummaryRow("Symbol", metadata.symbol ?? "—") +
        (metadata.logoUrl ? renderSummaryRow("Logo", metadata.logoUrl, { monospace: true }) : "") +
        (metadata.logoSvg ? renderSummaryRow("Logo", "On-chain image") : "")
      );
  }
}

function renderManagement({ asset, tracked }: AssetModel): string {
  if (!tracked) {
    return "";
  }
  return `
    <form id="decimals-form" class="s-card field-row">
      <label>
        Decimal places in the list
        <input id="decimals-input" type="number" min="0" max="18" value="${asset.decimals ?? 8}" />
      </label>
      <button type="submit" class="button secondary">Save</button>
    </form>
    ${asset.contract === "currency"
      ? renderGroup(renderRow({
          title: "Staking",
          note: "Stake XIAN and get a part of the network's fees",
          leadHtml: rowIcon(ICONS.zap),
          endHtml: ICONS.chevronRight,
          attributes: { "data-settings-page": "staking" }
        }))
      : `<button type="button" class="button quiet danger-text" data-remove-selected-asset>Remove from wallet</button>`}
  `;
}

export function renderAssetDetail(model: AssetModel): string {
  const { state, asset, tracked, metadata, balancesLoading } = model;
  const symbol = assetSymbol(asset);
  const logo = metadata.status === "loaded" ? metadata.logoSvg ?? metadata.logoUrl : null;
  const fiat = state.assetFiatValues[asset.contract];
  return `
    <div class="page">
      ${renderPageHeader(symbol, { "data-back-to-list": true })}
      <div class="statement">
        ${renderTokenIcon({ contract: asset.contract, symbol, icon: asset.icon ?? logo, tracked, size: 52 })}
        <strong>${renderBalance(asset, state, balancesLoading)} ${escapeHtml(symbol)}</strong>
        <span class="muted">${escapeHtml(fiat ?? assetSubline(asset))}</span>
      </div>
      ${renderCard(
        "Contract",
        renderSummaryRow("Address", asset.contract, { monospace: true }) + renderMetadata(metadata)
      )}
      ${renderManagement(model)}
      <footer class="page-actions">
        ${tracked
          ? `<button type="button" class="button" data-send-asset="${escapeAttribute(asset.contract)}">${ICONS.arrowUp} Send</button>`
          : `<button type="button" class="button" data-track-asset="${escapeAttribute(asset.contract)}">Add to wallet</button>`}
      </footer>
    </div>
  `;
}
