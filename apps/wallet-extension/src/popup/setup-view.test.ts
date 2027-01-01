import { describe, expect, it } from "vitest";

import {
  renderConnectScreen,
  renderImportChoices,
  renderLockScreen,
  renderPhraseScreen,
  renderProblemScreen,
  renderSetupForm,
  renderWelcome,
  type SetupForm
} from "./setup-view";

const forms: SetupForm[] = ["create", "importMnemonic", "importPrivateKey", "importBackup"];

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
      expect(renderSetupForm(form).includes('id="setup-confirm"')).toBe(form !== "importBackup");
    }
    expect(renderSetupForm("importBackup")).toContain("Backup password");
  });

  it("says how long a new password must be, but not for a backup's", () => {
    for (const form of forms) {
      expect(renderSetupForm(form).includes("At least 12 characters")).toBe(form !== "importBackup");
    }
  });

  it("returns from an import form to the list of imports, and from creating to the start", () => {
    expect(renderSetupForm("create")).toMatch(/aria-label="Back"[^>]* data-setup-mode="welcome"/);
    expect(renderSetupForm("importMnemonic")).toMatch(/aria-label="Back"[^>]* data-setup-mode="import"/);
  });

  it("keeps secrets away from spell checkers and form history", () => {
    for (const [form, field] of [["importMnemonic", "setup-mnemonic"], ["importPrivateKey", "setup-private-key"]] as const) {
      const tag = renderSetupForm(form).match(new RegExp(`<[^>]*id="${field}"[^>]*>`))?.[0];
      expect(tag).toContain('spellcheck="false"');
      expect(tag).toContain('autocomplete="off"');
    }
  });

  it("asks for the password only, and for no network before one is needed", () => {
    for (const form of forms) expect(renderSetupForm(form)).not.toMatch(/RPC|chain ID/i);
  });

  it("says how far a new wallet is", () => {
    expect(renderSetupForm("create")).toContain("Step 1 of 2");
    expect(renderPhraseScreen("alpha bravo", false)).toContain("Step 2 of 2");
    expect(renderSetupForm("importMnemonic") + renderConnectScreen()).not.toContain("Step");
  });

  it("explains what comes first when the file holds one account only", () => {
    expect(renderSetupForm("create", true)).toMatch(/holds one account.*Then you open the file/s);
    expect(renderSetupForm("create")).not.toContain("holds one account");
  });
});

describe("renderConnectScreen", () => {
  it("asks for the node and expected chain, can wait, and folds the rest away", () => {
    const [first, more] = renderConnectScreen().split("<details") as [string, string];
    expect(first.match(/<input/g)).toHaveLength(2);
    expect(first).toMatch(/id="connect-chain-id"[^>]*required/);
    expect(first).toMatch(/id="connect-rpc-url"[^>]*required/);
    for (const id of ["connect-name", "connect-dashboard-url", "connect-allow-insecure-http"]) expect(more).toContain(`id="${id}"`);
    expect(more).toContain("data-connect-later");
    expect(first).toMatch(/id="connect-rpc-url"[^>]*value=""/);
  });

  it("keeps an address that gave no answer, to correct it", () => {
    const html = renderConnectScreen({ name: "x.example", rpcUrl: "https://x.example/?a=\"b", chainId: "test-1", allowInsecureHttp: true });
    expect(html).toContain('value="https://x.example/?a=&quot;b"');
    expect(html).toContain('value="test-1"');
    expect(html).toMatch(/id="connect-allow-insecure-http"[^>]* checked/);
    // The name was only made from the address, so it follows the next one.
    expect(html).toMatch(/id="connect-name" value=""/);
    expect(renderConnectScreen({ name: "Mine", rpcUrl: "https://x.example" })).toContain('value="Mine"');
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
