import { describe, expect, it } from "vitest";

import { renderSettingsRoot, SETTINGS_PAGES, settingsGroups, type SettingsModel } from "./settings";

const model: SettingsModel = {
  accountCount: 2,
  hasPrivateKey: true,
  contactCount: 3,
  accountName: "alice",
  stakeToFetch: null,
  hasRecoveryPhrase: true,
  phraseUnsaved: false,
  autoLock: true,
  networkName: "Local node",
  networkStatus: "ready",
  explorerUrl: "http://127.0.0.1:8080/explorer",
  currency: "EUR",
  theme: "system",
  shellMode: "popup",
  version: "1.2.3"
};
const rows = (change: Partial<SettingsModel> = {}) =>
  settingsGroups({ ...model, ...change }).flatMap((group) => group.rows);
const row = (title: string, change: Partial<SettingsModel> = {}) =>
  rows(change).find((item) => item.title === title);

it("shows what is wrong in place of the value: both do not fit beside the title", () => {
  const html = renderSettingsRoot({ ...model, networkStatus: "unreachable" });
  expect(html).toContain("Unreachable");
  expect(html).not.toContain("Local node");
});

describe("settingsGroups", () => {
  it("files every settings page under exactly one category", () => {
    const pages = rows().flatMap((item) => ("page" in item.target ? [item.target.page] : []));
    expect([...pages].sort()).toEqual([...SETTINGS_PAGES].filter((page) => page !== "remove").sort());
  });

  it("leads to the staking of the account", () => {
    expect(row("Staking")).toMatchObject({ target: { page: "staking" } });
    expect(row("Staking", { stakeToFetch: "5.5" })?.attention).toBe("5.5 XIAN free");
  });

  it("shows the current choice beside each option", () => {
    expect(row("Accounts")?.value).toBe("2");
    expect(row("Contacts")?.value).toBe("3");
    expect(row("Names")?.value).toBe("alice");
    expect(row("Names", { accountName: null })?.value).toBeUndefined();
    expect(row("Networks")?.value).toBe("Local node");
    expect(row("Appearance")?.value).toBe("System");
    expect(row("Appearance", { theme: "dark" })?.value).toBe("Dark");
    expect(row("Currency")?.value).toBe("EUR");
    expect(row("Open wallet in")?.value).toBe("Popup");
    expect(row("Open wallet in", { shellMode: "sidePanel" })?.value).toBe("Side panel");
    expect(row("Contacts", { contactCount: 0 })?.value).toBeUndefined();
  });

  it("offers only what this wallet has", () => {
    expect(row("Change keys")).toMatchObject({ target: { href: "protect.html#keys" } });
    // One way for every kind of account: the page finds out which steps it takes.
    expect(row("Change keys", { hasRecoveryPhrase: false })).toMatchObject({ target: { href: "protect.html#keys" } });
    expect(row("Hybrid account keys")).toBeUndefined();
    expect(row("Recovery phrase", { hasRecoveryPhrase: false })).toBeUndefined();
    expect(row("Private key")).toBeDefined();
    expect(row("Private key", { hasPrivateKey: false })).toBeUndefined();
    expect(row("Block explorer", { explorerUrl: null })).toBeUndefined();
  });

  it("flags what needs the user's attention", () => {
    expect(row("Recovery phrase")).not.toHaveProperty("attention", expect.any(String));
    expect(row("Recovery phrase", { phraseUnsaved: true })?.attention).toBe("Not saved yet");
    expect(row("Networks")?.attention).toBeUndefined();
    expect(row("Networks", { networkStatus: "unreachable" })?.attention).toBe("Unreachable");
    expect(row("Networks", { networkStatus: "mismatch" })?.attention).toBe("Wrong chain");
  });
});

describe("renderSettingsRoot", () => {
  it("renders the switch in place and links the pages", () => {
    const html = renderSettingsRoot(model);
    expect(html).toMatch(/role="switch"[^>]*aria-checked="true"/);
    expect(renderSettingsRoot({ ...model, autoLock: false })).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(html).toContain('data-settings-page="networks"');
    expect(html).toContain('href="http://127.0.0.1:8080/explorer"');
    expect(html).toContain("1.2.3");
  });

  it("escapes a network name", () => {
    expect(renderSettingsRoot({ ...model, networkName: "<img src=x>" })).not.toContain("<img");
  });
});
