import { describe, expect, it } from "vitest";

import type { PopupRuntimeState } from "../shared/messages";
import { enterDirection, renderAccountsSheet, renderHeader, renderNav } from "./shell-view";

const accounts = [
  { index: 0, name: "Main", publicKey: "ab".repeat(32) },
  { index: 1, name: "<b>Savings</b>", publicKey: "cd".repeat(32) }
];
const state = {
  accounts,
  publicKey: accounts[0]!.publicKey,
  activeAccountIndex: 0,
  seedSource: "mnemonic",
  networkStatus: "ready",
  activeNetworkName: "Local node"
} as unknown as PopupRuntimeState;

describe("enterDirection", () => {
  it("moves with the user: deeper is forward, up is back, a sibling only fades", () => {
    const home = { key: "home", depth: 0 };
    const send = { key: "send", depth: 1 };
    const review = { key: "send:review", depth: 2 };
    expect(enterDirection(home, send)).toBe("forward");
    expect(enterDirection(review, send)).toBe("back");
    expect(enterDirection(home, { key: "apps", depth: 0 })).toBe("fade");
    expect(enterDirection(null, home)).toBe("fade");
  });

  it("stays still when the same page is drawn again", () => {
    expect(enterDirection({ key: "send", depth: 1 }, { key: "send", depth: 1 })).toBeNull();
  });
});

describe("renderHeader", () => {
  it("names the account and the network everything is signed for", () => {
    const html = renderHeader(state);
    expect(html).toContain("Main");
    expect(html).toContain("Local node");
    expect(html).toContain("data-toggle-account-menu");
  });

  it("warns on the network itself when it cannot be trusted", () => {
    expect(renderHeader(state)).toContain('data-status="ready"');
    expect(renderHeader({ ...state, networkStatus: "mismatch" })).toContain('data-status="mismatch"');
  });
});

describe("the picture of the account in use", () => {
  const profile = { account: accounts[0]!.publicKey, name: "alice", image: "data:image/png;base64,AAAA" };

  it("shows in the header and beside that account only", () => {
    expect(renderHeader(state, profile)).toContain(profile.image);
    expect(renderAccountsSheet(state, profile).split(profile.image)).toHaveLength(2);
  });

  it("never shows for another account", () => {
    expect(renderHeader({ ...state, activeAccountIndex: 1, publicKey: accounts[1]!.publicKey }, profile)).not.toContain(profile.image);
  });
});

describe("renderAccountsSheet", () => {
  it("marks the account in use and escapes names", () => {
    const html = renderAccountsSheet(state);
    expect(html).toMatch(/data-switch-account="0"[^>]*aria-current="true"/);
    expect(html).not.toMatch(/data-switch-account="1"[^>]*aria-current/);
    expect(html).not.toContain("<b>Savings</b>");
  });

  it("adds accounts to every wallet, also to one that came from a private key", () => {
    expect(renderAccountsSheet({ ...state, seedSource: "privateKey" } as PopupRuntimeState)).toContain("data-add-account-prompt");
  });

  it("marks the address in use of an account that has two, and says when one has none", () => {
    const [main] = accounts, second = { ...main!, name: "Main (new)", publicKey: "ef".repeat(32) };
    const html = renderAccountsSheet({ ...state, publicKey: second.publicKey, accounts: [main!, second, { index: 1, name: "Key" }] });
    expect(html.match(/aria-current/g)).toHaveLength(1);
    expect(html).toMatch(/data-address="(ef){32}"[^>]*aria-current="true"/);
    expect(html).toContain("No address on this network");
    expect(renderHeader({ ...state, publicKey: second.publicKey, accounts: [main!, second] })).toContain("Main (new)");
  });
});

describe("renderNav", () => {
  it("marks the open tab and slides the indicator from the last one", () => {
    const html = renderNav("apps", "home");
    expect(html).toMatch(/data-tab="apps"[^>]*aria-current="page"/);
    expect(html).toContain("--from: 0; --to: 2");
  });
});
