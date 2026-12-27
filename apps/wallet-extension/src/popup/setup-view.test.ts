import { describe, expect, it } from "vitest";

import {
  renderImportChoices,
  renderLockScreen,
  renderPhraseScreen,
  renderProblemScreen,
  renderSetupForm,
  renderWelcome,
  type SetupForm
} from "./setup-view";

const forms: SetupForm[] = ["create", "importMnemonic", "importPrivateKey", "importBackup"];
const network = { rpcUrl: "http://127.0.0.1:26657", dashboardUrl: "" };

it("says why the wallet cannot open, escaped, and offers nothing that would replace it", () => {
  const html = renderProblemScreen("Update <b>now</b>.");
  expect(html).toContain("Update &lt;b&gt;now&lt;/b&gt;.");
  expect(html).not.toContain("data-setup-mode");
});

describe("first run", () => {
  it("offers a new wallet or an existing one, and names every way back in", () => {
    expect(renderWelcome()).toContain('data-setup-mode="create"');
    expect(renderWelcome()).toContain('data-setup-mode="import"');
    for (const form of forms.slice(1)) {
      expect(renderImportChoices()).toContain(`data-setup-mode="${form}"`);
    }
  });

  it("asks twice for a password the user is inventing, once for a backup's", () => {
    for (const form of forms) {
      expect(renderSetupForm(form, network).includes('id="setup-confirm"')).toBe(form !== "importBackup");
    }
    expect(renderSetupForm("importBackup", network)).toContain("Backup password");
  });

  it("says how long a new password must be, but not for a backup's", () => {
    for (const form of forms) {
      expect(renderSetupForm(form, network).includes("At least 12 characters")).toBe(form !== "importBackup");
    }
  });

  it("returns from an import form to the list of imports, and from creating to the start", () => {
    expect(renderSetupForm("create", network)).toMatch(/aria-label="Back"[^>]* data-setup-mode="welcome"/);
    expect(renderSetupForm("importMnemonic", network)).toMatch(/aria-label="Back"[^>]* data-setup-mode="import"/);
  });

  it("keeps secrets away from spell checkers and form history", () => {
    for (const [form, field] of [["importMnemonic", "setup-mnemonic"], ["importPrivateKey", "setup-private-key"]] as const) {
      const tag = renderSetupForm(form, network).match(new RegExp(`<[^>]*id="${field}"[^>]*>`))?.[0];
      expect(tag).toContain('spellcheck="false"');
      expect(tag).toContain('autocomplete="off"');
    }
  });

  it("does not ask for a network when the backup brings its own", () => {
    expect(renderSetupForm("create", network)).toContain('id="setup-rpc-url" value="http://127.0.0.1:26657"');
    expect(renderSetupForm("importBackup", network)).not.toContain("setup-rpc-url");
  });
});

describe("renderPhraseScreen", () => {
  const phrase = "alpha bravo charlie";

  it("numbers the words by order and covers them until asked", () => {
    const html = renderPhraseScreen(phrase, false);
    expect(html.match(/<li>/g)).toHaveLength(3);
    expect(html).toMatch(/is-covered/);
    expect(html).toContain("data-uncover-phrase");
    expect(renderPhraseScreen(phrase, true)).not.toMatch(/is-covered|data-uncover-phrase/);
    // The words don't open an account that got new keys.
    expect(html).toContain("need a backup file of their own");
    expect(html).not.toContain("only way");
  });

  it("only takes 'saved' for an answer once the words were shown", () => {
    const saved = (html: string) => html.match(/<button[^>]*data-phrase-saved[^>]*>/)?.[0];
    expect(saved(renderPhraseScreen(phrase, false))).toContain("disabled");
    expect(saved(renderPhraseScreen(phrase, true))).not.toContain("disabled");
    expect(renderPhraseScreen(phrase, false)).toContain("data-phrase-later");
  });
});

describe("renderLockScreen", () => {
  const locked = { address: "ab".repeat(32), banner: "Wallet is locked.", confirmRemoval: false };

  it("asks for the password, and warns before the wallet is removed", () => {
    expect(renderLockScreen(locked)).toContain("Wallet is locked.");
    expect(renderLockScreen(locked)).toContain('id="unlock-password"');
    expect(renderLockScreen(locked)).not.toContain("data-lock-confirm-remove");
    expect(renderLockScreen({ ...locked, confirmRemoval: true })).toContain("data-lock-confirm-remove");
  });
});
