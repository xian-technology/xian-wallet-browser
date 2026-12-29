import type { NewKeysOpen } from "@xian-tech/client";
import type { WalletKeyChange, WalletUpgrade } from "@xian-tech/wallet-core";
import { describe, expect, it } from "vitest";

import { protectPage } from "./view";

const account = { publicKey: "ab".repeat(32), others: [] as string[] };
type Open = Extract<WalletUpgrade, { state: "open" }>;
const open: Open = { ...account, state: "open", cost: "8.192", balance: "100", missing: null, left: "91.808", keys: "none" };
const page = (upgrade: WalletUpgrade) => protectPage({ view: "account", name: "Account 1", upgrade });
const text = (upgrade: WalletUpgrade) => {
  const { title, lead, bodyHtml } = page(upgrade);
  return `${title} ${lead} ${bodyHtml.replace(/<[^>]+>/g, " ")}`.replace(/\s+/g, " ");
};

describe("the page Protect your account", () => {
  it("says the cost, what stays, that it is final and that somebody else could be first", () => {
    const said = text({ ...open, keys: "saved" });
    expect(said).toContain("costs 8.192 XIAN . 91.808 XIAN stay");
    expect(said).toContain("can't be undone");
    expect(said).toContain("old key or recovery phrase can do nothing");
    expect(said).toContain("Whoever has your old key could do this before you");
  });

  it("opens the last step only after the file was opened again", () => {
    const sendOff = (keys: Open["keys"]) => /data-do="send" disabled/.test(page({ ...open, keys }).bodyHtml);
    expect([sendOff("none"), sendOff("created"), sendOff("saved")]).toEqual([true, true, false]);
    const checkOff = (keys: Open["keys"]) => /<button type="submit" class="button" disabled>Check/.test(page({ ...open, keys }).bodyHtml);
    expect([checkOff("none"), checkOff("created")]).toEqual([true, false]);
  });

  it("says how much is missing and gives the address instead of the steps", () => {
    const poor = { ...open, balance: "3", missing: "5.192", left: null };
    expect(text(poor)).toContain("Get 5.192 XIAN");
    expect(text(poor)).toContain(account.publicKey);
    expect(page(poor).bodyHtml).not.toContain("<form");
  });

  it("offers no step where there is none to take", () => {
    for (const state of ["none", "done", "unlisted", "closed", "sent"] as const) {
      const { title, lead, bodyHtml } = page({ ...account, state });
      expect(title.length * lead.length).toBeGreaterThan(0);
      expect(bodyHtml).not.toMatch(/<form|data-do=/);
    }
    expect(text({ ...account, state: "done" })).toContain("is protected");
  });

  it("uses no technical words", () => {
    const states: WalletUpgrade[] = [
      open, { ...open, keys: "saved" }, { ...open, missing: "1", left: null },
      ...(["none", "done", "elsewhere", "unlisted", "closed", "sent"] as const).map((state) => ({ ...account, state }))
    ];
    for (const state of states) expect(text(state)).not.toMatch(/enrol|ML-DSA|policy|legacy|hybrid|chi\b/i);
  });

  it("lets the holder open the file where the keys were changed", () => {
    expect(page({ ...account, state: "elsewhere" }).bodyHtml).toContain('<form id="open"');
    const replaced = page({ ...account, state: "replaced" });
    expect(replaced.bodyHtml).toMatch(/<form id="open"[\s\S]*type="file"[\s\S]*type="password"/);
    expect(replaced.lead).toContain("If it wasn't you");
  });

  it("names the other old accounts and escapes what the holder called them", () => {
    expect(page({ ...open, others: ["<b>Savings</b>"] }).bodyHtml).toContain("&lt;b&gt;Savings");
  });

  it("asks for the wallet's password while it is locked, and offers another try after a failure", () => {
    expect(protectPage({ view: "locked" }).bodyHtml).toContain('id="unlock"');
    expect(protectPage({ view: "problem", message: "<x>" }).bodyHtml).toContain("&lt;x&gt;");
    expect(protectPage({ view: "empty" }).bodyHtml).toBe("");
    expect(protectPage({ view: "loading" }).lead).toContain("Checking");
  });
});

describe("the page Change the keys", () => {
  const me = { publicKey: "cd".repeat(32) };
  const ready: Extract<WalletKeyChange, { state: "open" }> = { ...me, state: "open", cost: "8.192", balance: "20", missing: null, left: "11.808", keys: "saved" };
  const { publicKey: _, ...steps } = ready;
  const again: NewKeysOpen = { ...steps, keys: "none" };
  const change = (now: WalletKeyChange, start = false) => protectPage({ view: "keys", name: "Savings", change: now, start });
  const words = (now: WalletKeyChange) => {
    const { title, lead, bodyHtml } = change(now);
    return `${title} ${lead} ${bodyHtml.replace(/<[^>]+>/g, " ")}`.replace(/\s+/g, " ");
  };

  it("keeps its title while the wallet is locked or the network is away", () => {
    for (const model of [{ view: "loading" }, { view: "locked" }, { view: "problem", message: "no" }] as const) expect(protectPage(model, "Change the keys").title).toBe("Change the keys");
  });

  it("recommends a new wallet first, and says what stays open", () => {
    expect(change(ready).lead).toMatch(/^If somebody may have seen your recovery phrase, the safe way is a new wallet/);
    expect(words(ready)).toContain("All other accounts of the same recovery phrase stay open to whoever knows it");
    expect(change(ready).bodyHtml).toContain("create-account#if-somebody-saw-your-words");
  });

  it("says the cost and what follows, and opens the last step after the file was opened again", () => {
    expect(words(ready)).toContain("costs 8.192 XIAN . 11.808 XIAN stay");
    expect(words(ready)).toContain("can't be undone");
    expect(words(ready)).toContain("recovery phrase no longer opens it");
    expect(words(ready)).not.toMatch(/old network|old private key/);
    const off = (keys: "created" | "saved") => /data-do="sendKeys" disabled/.test(change({ ...ready, keys }).bodyHtml);
    expect([off("created"), off("saved")]).toEqual([true, false]);
    // The page knows by these names which keys to save and check.
    expect([...change({ ...ready, keys: "created" }).bodyHtml.matchAll(/<form id="(\w+)"/g)].map(([, id]) => id)).toEqual(["saveKeys", "checkKeys"]);
  });

  it("has an answer for every account that can't", () => {
    expect(words({ ...me, state: "unused" })).toMatch(/never sent anything.*create a new wallet and send everything there/);
    expect(words({ ...me, state: "not_from_phrase" })).toContain("can't be changed here");
    expect(words({ ...me, state: "sent" })).toContain("nothing gets lost");
    expect(words({ ...me, state: "changed", again })).toContain("phrase alone doesn't open it");
    expect(change({ ...me, state: "replaced" }).bodyHtml).toContain('<form id="open"');
    expect(words({ ...ready, balance: "3", missing: "5.192", left: null })).toContain("Get 5.192 XIAN");
    for (const state of ["unused", "not_from_phrase", "sent"] as const) expect(change({ ...me, state }).bodyHtml).not.toMatch(/<form|data-do=/);
  });

  it("uses no technical words", () => {
    const all: WalletKeyChange[] = [ready, { ...ready, missing: "1", left: null }, ...(["unused", "not_from_phrase", "sent", "replaced"] as const).map((state) => ({ ...me, state })), { ...me, state: "changed", again }, { ...me, state: "from_file", again }, { ...me, state: "from_file", again: { ...again, keys: "saved" } }];
    for (const state of all) expect(words(state)).not.toMatch(/rotat|epoch|master|policy|legacy|hybrid|chi\b/i);
  });

  it("asks for the file from before in the last step, only where the phrase can't do it", () => {
    const file: WalletKeyChange = { ...me, state: "from_file", again };
    expect(change(file).bodyHtml).toContain('data-do="start"');
    expect(change(file).bodyHtml).not.toContain("<form");
    const forms = (html: string) => [...html.matchAll(/<form id="(\w+)"/g)].map(([, id]) => id);
    expect(forms(change(file, true).bodyHtml)).toEqual(["saveKeys", "checkKeys", "sendWithFile"]);
    // Steps that were begun go on without being asked.
    const saved = change({ ...file, again: { ...again, keys: "saved" } }).bodyHtml;
    expect(forms(saved)).toEqual(["saveKeys", "checkKeys", "sendWithFile"]);
    expect(saved).toMatch(/id="old-file"/);
    expect(new Set([...saved.matchAll(/ id="([\w-]+)"/g)].map(([, id]) => id)).size).toBe([...saved.matchAll(/ id="/g)].length);
    expect(words(file)).not.toContain("recovery phrase");
    const done = protectPage({ view: "keys", name: "Savings", change: file, done: true });
    expect(done.title).toBe("Your account has its new keys");
    expect(done.bodyHtml).toContain("Keep the new backup file");
    expect(done.bodyHtml).not.toMatch(/<form|data-do=/);
    expect(forms(change(ready).bodyHtml)).not.toContain("sendWithFile");
  });
});

describe("the page Open an account from a file", () => {
  it("asks for file and password, and for the address only if the file has several accounts", () => {
    const html = protectPage({ view: "file", several: false }).bodyHtml;
    expect(html).toMatch(/<form id="add"[\s\S]*type="file"[\s\S]*type="password"/);
    expect(html).not.toContain('id="address"');
    expect(protectPage({ view: "file", several: true }).bodyHtml).toMatch(/id="address"[^>]*required/);
  });

  it("says when the account is there and that its file stays important", () => {
    const { title, bodyHtml } = protectPage({ view: "added", name: "<b>Mine</b>", publicKey: "ef".repeat(32) });
    expect(title).toBe("Your account is here");
    expect(bodyHtml).toContain("&lt;b&gt;Mine");
    expect(bodyHtml).toMatch(/Keep the file/);
  });
});
