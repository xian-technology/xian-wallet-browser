import { describe, expect, it } from "vitest";

import type { PopupRuntimeState } from "../shared/messages";
import { renderAssetDetail, type AssetModel } from "./asset-view";

const state = {
  watchedAssets: [{ contract: "con_gold", name: "Gold", symbol: "GLD", decimals: 2 }],
  assetBalances: { con_gold: "3.5" },
  assetFiatValues: {},
  detectedAssets: []
} as unknown as PopupRuntimeState;
const model: AssetModel = {
  state,
  asset: state.watchedAssets[0]!,
  tracked: true,
  balancesLoading: false,
  metadata: { status: "loaded", name: "<b>Gold</b>", symbol: "GLD", logoUrl: null, logoSvg: "<svg></svg>" }
};

describe("renderAssetDetail", () => {
  it("sends the asset it shows", () => {
    expect(renderAssetDetail(model)).toContain('data-send-asset="con_gold"');
    expect(renderAssetDetail({ ...model, tracked: false })).not.toContain("data-send-asset");
  });

  it("offers to add a found token and to remove an added one, but never XIAN", () => {
    expect(renderAssetDetail({ ...model, tracked: false })).toContain("data-track-asset");
    expect(renderAssetDetail(model)).toContain("data-remove-selected-asset");
    const xian = { contract: "currency", name: "Xian", symbol: "XIAN" };
    expect(renderAssetDetail({ ...model, asset: xian })).not.toContain("data-remove-selected-asset");
  });

  it("offers to stake XIAN, and only XIAN", () => {
    const xian = { contract: "currency", name: "Xian", symbol: "XIAN" };
    expect(renderAssetDetail({ ...model, asset: xian })).toContain('data-settings-page="staking"');
    expect(renderAssetDetail(model)).not.toContain('data-settings-page="staking"');
  });

  it("draws the logo on the chain rather than one on a server that would see who is looking", () => {
    const html = renderAssetDetail({ ...model, metadata: { ...model.metadata, logoUrl: "https://x.example/logo.png" } as AssetModel["metadata"] });
    expect(html).toContain('src="data:image/svg+xml');
    expect(html).not.toContain('src="https://');
  });

  it("shows what the contract says about itself, escaped", () => {
    const html = renderAssetDetail(model);
    expect(html).toContain("&lt;b&gt;Gold&lt;/b&gt;");
    expect(html).toContain("On-chain image");
    expect(renderAssetDetail({ ...model, metadata: { status: "loading" } })).toContain("skeleton");
    expect(renderAssetDetail({ ...model, metadata: { status: "unavailable" } })).toContain("could not be read");
  });
});
