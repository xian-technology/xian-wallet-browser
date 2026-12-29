import type { ApprovalView, WalletUpgrade } from "@xian-tech/wallet-core";
import { ACCOUNT_TEXT } from "@xian-tech/client";
import { describe, expect, it } from "vitest";

import type { PopupRuntimeState } from "../shared/messages";
import { addressNote, renderHome, renderManageAssets, renderNextStep, renderNotReady, renderReceive, type HomeModel } from "./home-view";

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
  pendingApprovals: [] as ApprovalView[]
} as unknown as PopupRuntimeState;

const model: HomeModel = {
  state,
  balancesLoading: false,
  balanceChanged: false,
  phraseUnsaved: false,
  accountFileWaits: false,
  stakeToFetch: null,
  upgrade: null,
  currency: "EUR",
  fiat: null,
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
    for (const standing of ["none", "done"] as const) {
      expect(html({ upgrade: { ...account, state: standing } })).toBe(html());
      expect(renderNotReady("Send", { "data-back-home": true }, state, { ...account, state: standing })).toBeNull();
    }
    expect(renderNotReady("Send", { "data-back-home": true }, state, null)).toBeNull();
  });

  it("says in place of sending why it is not possible yet, and offers the step only while it can be done", () => {
    const send = (upgrade: WalletUpgrade) => renderNotReady("Send", { "data-back-home": true }, model.state, upgrade)!;
    expect(send(open)).toContain('href="protect.html"');
    expect(send(open)).toContain("data-back-home");
    for (const state of ["elsewhere", "replaced"] as const) expect(send({ ...account, state })).toMatch(/href="protect.html"[^>]*>Open the backup file/);
    for (const state of ["closed", "unlisted", "sent"] as const) {
      expect(send({ ...account, state })).toContain('class="empty"');
      expect(send({ ...account, state })).not.toContain("protect.html");
    }
  });
});

describe("what comes next", () => {
  it("opens by itself after a restored wallet, says why, and can wait", () => {
    const page = renderNextStep(open)!;
    expect(page).toContain("Protect your account");
    expect(page).toContain('href="protect.html"');
    expect(page).toContain("data-next-step-later");
    expect(renderNextStep({ ...account, state: "replaced" })).toContain("Open the backup file");
    for (const upgrade of [null, { ...account, state: "none" }, { ...account, state: "done" }] as const) expect(renderNextStep(upgrade)).toBeNull();
  });

  it("tells an empty account how it gets XIAN, and only when that is known and possible", () => {
    const empty = { ...state, assetBalances: { currency: "0" } };
    expect(html({ state: empty })).toMatch(/Get XIAN[\s\S]*Share your address/);
    expect(html()).not.toContain("Get XIAN");
    expect(html({ state: { ...state, assetBalances: { currency: null } } })).not.toContain("Get XIAN");
    expect(html({ state: empty, upgrade: { ...account, state: "unlisted" } })).not.toContain("Get XIAN");
    expect(html({ state: { ...empty, networkStatus: "unreachable" } })).not.toContain("Get XIAN");
  });

  it("reminds of the account file that the wallet was made for", () => {
    expect(html({ accountFileWaits: true })).toContain('href="protect.html#file"');
    expect(html()).not.toContain("protect.html#file");
  });
});

describe("an account without an address on this network", () => {
  const without = (missingAddress: string) => ({ ...state, publicKey: undefined, missingAddress }) as PopupRuntimeState;

  it("shows no address, says why, and offers the one way on", () => {
    const waiting = html({ state: without(ACCOUNT_TEXT.waiting) });
    expect(waiting).not.toContain("data-copy-address");
    expect(waiting).toContain("Waiting for the network");
    expect(waiting).toContain("data-refresh");
    const none = html({ state: without(ACCOUNT_TEXT.none) });
    expect(none).toContain("No address on this network");
    expect(none).toContain("data-add-account-prompt");
    expect(html()).not.toContain("data-add-account-prompt");
  });

  it("can't send or receive", () => {
    const page = renderNotReady("Receive", { "data-close-receive": true }, without(ACCOUNT_TEXT.waiting), null)!;
    expect(page).toContain(ACCOUNT_TEXT.waiting);
    expect(page).toContain("data-close-receive");
  });

  it("shows an address that the network has not confirmed, to copy with a note", () => {
    const address = "ab".repeat(32);
    expect(html({ state: { ...state, publicKey: address, addressUnchecked: true, networkStatus: "unreachable" } })).toContain("data-copy-address");
    const note = (addressUnchecked: boolean, networkStatus: PopupRuntimeState["networkStatus"]) => addressNote({ addressUnchecked, networkStatus });
    expect([note(true, "unreachable"), note(true, "ready"), note(false, "unreachable"), note(false, "ready")])
      .toEqual([ACCOUNT_TEXT.unchecked, ACCOUNT_TEXT.unchecked, ACCOUNT_TEXT.unreachable, null]);
    const page = renderReceive(address, null, ACCOUNT_TEXT.unchecked);
    expect(page).toContain(ACCOUNT_TEXT.unchecked);
    expect(page).toContain("data-copy-address");
    expect(renderReceive(address, null, null)).not.toContain("banner");
  });

  it("names a node with odd answers, and leads to the networks", () => {
    const odd = html({ state: { ...state, nodeWarning: ACCOUNT_TEXT.contradiction } });
    expect(odd).toContain("This node gives odd answers");
    expect(odd).toContain("data-open-networks");
    expect(odd).toContain("data-copy-address");
  });
});

describe("renderHome", () => {
  it("leads with the XIAN balance, whole coins before the fraction", () => {
    expect(html()).toContain('1,234,567<span class="amount-fraction">.25</span>');
    expect(html()).toContain('title="Show it in EUR"');
  });

  it("leads with the amount in the user's currency instead, once they want that", () => {
    const fiat = html({ fiat: "≈ 308.63" });
    expect(fiat).toContain('≈ 308<span class="amount-fraction">.63</span><span class="hero-unit">EUR</span>');
    expect(fiat).toContain('title="Show it in XIAN"');
    expect(fiat.split('class="hero"')[1]!.split("</section>")[0]).not.toContain("1,234,567");
    expect(html({ fiat: "≈ 308.63", balancesLoading: true })).not.toContain("308");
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
  expect(renderReceive(address, null, null)).toMatch(/data-settings-page="names"[\s\S]*Get paid by name/);
  expect(renderReceive(address, profile, null)).toMatch(/data-settings-page="names"[\s\S]*alice[\s\S]*Others can pay you by this name/);
  // The answer for another account may still be on the page after a switch.
  expect(renderReceive("cd".repeat(32), profile, null)).toContain("Get paid by name");
});
