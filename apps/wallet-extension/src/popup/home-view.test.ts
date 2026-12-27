import type { ApprovalView, WalletUpgrade } from "@xian-tech/wallet-core";
import { describe, expect, it } from "vitest";

import type { PopupRuntimeState } from "../shared/messages";
import { renderHome, renderManageAssets, renderNeedsUpgrade, renderReceive, type HomeModel } from "./home-view";

const state = {
  publicKey: "ab".repeat(32),
  networkStatus: "ready",
  activeNetworkId: "local",
  activeNetworkName: "Local node",
  assetNetworkStates: {},
  watchedAssets: [
    { contract: "currency", name: "Xian", symbol: "XIAN", decimals: 8 },
    { contract: "con_gold", name: "Gold", symbol: "GLD", decimals: 2, order: 1 }
  ],
  detectedAssets: [{ contract: "con_drop", name: "Xian", symbol: "XIAN", balance: "5", tracked: false }],
  assetBalances: { currency: "1234567.25", con_gold: "3" },
  assetFiatValues: { currency: "$12.34" },
  pendingApprovals: [] as ApprovalView[]
} as unknown as PopupRuntimeState;

const model: HomeModel = {
  state,
  balancesLoading: false,
  balanceChanged: false,
  phraseUnsaved: false,
  stakeToFetch: null,
  upgrade: null,
  swap: { status: "available", reason: null }
};
const html = (change: Partial<HomeModel> = {}) => renderHome({ ...model, ...change });

const account = { publicKey: "ab".repeat(32), others: [] };
const open: WalletUpgrade = { ...account, state: "open", cost: "8.192", balance: "100", missing: null, left: "91.808", keys: "none" };

describe("an account from the old network", () => {
  it("finds one clear step on the home page", () => {
    expect(html({ upgrade: open })).toContain('href="protect.html"');
    expect(html({ upgrade: open })).toContain("Protect your account");
    expect(html({ upgrade: { ...open, missing: "5.192", left: null } })).toContain("5.192 XIAN are missing");
    expect(html({ upgrade: { ...account, state: "sent" } })).toContain("working on it");
    expect(html({ upgrade: { ...account, state: "closed" } })).toContain("over");
    expect(html({ upgrade: { ...account, state: "unlisted" } })).toContain("not on the list");
    expect(html({ upgrade: { ...account, state: "elsewhere" } })).toContain("backup file");
  });

  it("changes nothing for accounts that need no new keys", () => {
    for (const state of ["none", "done"] as const) {
      expect(html({ upgrade: { ...account, state } })).toBe(html());
      expect(renderNeedsUpgrade("Send", { "data-back-home": true }, { ...account, state })).toBeNull();
    }
    expect(renderNeedsUpgrade("Send", { "data-back-home": true }, null)).toBeNull();
  });

  it("says in place of sending why it is not possible yet, and offers the step only while it can be done", () => {
    const send = (upgrade: WalletUpgrade) => renderNeedsUpgrade("Send", { "data-back-home": true }, upgrade)!;
    expect(send(open)).toContain('href="protect.html"');
    expect(send(open)).toContain("data-back-home");
    for (const state of ["closed", "unlisted", "elsewhere", "sent"] as const) {
      expect(send({ ...account, state })).toContain('class="empty"');
      expect(send({ ...account, state })).not.toContain("protect.html");
    }
  });
});

describe("renderHome", () => {
  it("leads with the XIAN balance, whole coins before the fraction", () => {
    expect(html()).toContain('1,234,567<span class="amount-fraction">.25</span>');
    expect(html()).toContain("$12.34");
  });

  it("covers balances that are still loading", () => {
    expect(html({ balancesLoading: true })).not.toContain("1,234,567");
    expect(html({ balancesLoading: true })).toContain("skeleton");
  });

  it("shows the name of the account beside its address", () => {
    const named = (account: string, name: string | null) => html({ profile: { account, name, image: null } });
    expect(named("ab".repeat(32), "alice")).toContain("<strong>alice</strong>");
    expect(named("cd".repeat(32), "alice")).not.toContain("alice");
    expect(named("ab".repeat(32), null)).toBe(html());
  });

  it("explains why swapping is off", () => {
    expect(html()).toContain("data-go-trade");
    const off = html({ swap: { status: "unavailable", reason: "No DEX here." } });
    expect(off).not.toContain("data-go-trade");
    expect(off).toContain('title="No DEX here."');
  });

  it("puts requests that wait for the user first, and escapes what sites send", () => {
    const approval = { id: "a1", title: "<i>Send</i>", origin: "https://swap.example" } as ApprovalView;
    const waiting = html({ state: { ...state, pendingApprovals: [approval] } });
    expect(waiting).toContain('data-open-approval="a1"');
    expect(waiting).toContain("swap.example");
    expect(waiting).not.toContain("<i>Send</i>");
    expect(waiting.indexOf("data-open-approval")).toBeLessThan(waiting.indexOf("data-select-token"));
    expect(html()).not.toContain("Pending");
  });

  it("reminds of an unsaved recovery phrase and of a network it cannot trust", () => {
    expect(html({ phraseUnsaved: true })).toContain('data-settings-page="phrase"');
    expect(html({ phraseUnsaved: true })).not.toContain("only way");
    expect(html()).not.toContain('data-settings-page="phrase"');
    expect(html({ state: { ...state, networkStatus: "unreachable" } })).toContain("cannot be reached");
    expect(html({ state: { ...state, networkStatus: "mismatch" } })).toContain("different chain");
  });

  it("reminds of stake that waits to be moved, first of all", () => {
    const reminder = html({ stakeToFetch: "1234.123456789", phraseUnsaved: true });
    expect(reminder).toContain("1,234.12345678 XIAN are free");
    expect(reminder.indexOf('data-settings-page="staking"')).toBeGreaterThan(-1);
    expect(reminder.indexOf('data-settings-page="staking"')).toBeLessThan(reminder.indexOf('data-settings-page="phrase"'));
    expect(html()).not.toContain('data-settings-page="staking"');
  });

  it("announces found tokens instead of mixing them with the user's own", () => {
    expect(html()).toContain("1 token found");
    expect(html()).not.toContain('data-select-token="con_drop"');
  });
});

describe("renderManageAssets", () => {
  it("lists every asset with its visibility, and offers found ones", () => {
    const hidden = {
      ...state,
      watchedAssets: [state.watchedAssets[0]!, { ...state.watchedAssets[1]!, hidden: true }]
    } as PopupRuntimeState;
    const page = renderManageAssets(hidden);
    expect(page).toMatch(/data-toggle-hide="currency"[^>]*aria-checked="true"/);
    expect(page).toMatch(/data-toggle-hide="con_gold"[^>]*aria-checked="false"/);
    expect(page).toContain('data-track-asset="con_drop"');
    expect(page).toContain('data-select-token="con_drop"');
  });
});

it("offers a name where the address is given away, and shows the one there is", () => {
  const address = "ab".repeat(32);
  const profile = { account: address, name: "alice", image: null };
  expect(renderReceive(address, null)).toMatch(/data-settings-page="names"[\s\S]*Get paid by name/);
  expect(renderReceive(address, profile)).toMatch(/data-settings-page="names"[\s\S]*alice[\s\S]*Others can pay you by this name/);
  // The answer for another account may still be on the page after a switch.
  expect(renderReceive("cd".repeat(32), profile)).toContain("Get paid by name");
});
