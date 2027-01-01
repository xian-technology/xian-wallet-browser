import { describe, expect, it } from "vitest";

import type { PopupRuntimeState } from "../shared/messages";
import {
  renderAccountsPage,
  renderBackupPage,
  renderContactsPage,
  renderCurrencyPage,
  renderNetworkForm,
  renderNetworksPage,
  renderRemovePage,
  renderSecretPage
} from "./settings-pages";

const state = {
  accounts: [
    { index: 0, name: "Main", publicKey: "ab".repeat(32) },
    { index: 1, name: "Savings", publicKey: "cd".repeat(32) }
  ],
  activeAccountIndex: 1,
  publicKey: "cd".repeat(32),
  activeNetworkId: "local",
  chainId: "xian-local-1",
  networkStatus: "ready",
  networkPresets: [
    { id: "local", name: "Local node", chainId: "xian-local-1", rpcUrl: "http://127.0.0.1:26657", builtin: true },
    { id: "mine", name: "<b>Mine</b>", rpcUrl: "http://10.0.0.2:26657", builtin: false, allowInsecureHttp: true }
  ]
} as unknown as PopupRuntimeState;

describe("accounts page", () => {
  it("never offers to remove the first account", () => {
    const html = renderAccountsPage(state, null);
    expect(html).toContain('data-delete-account="1"');
    expect(html).not.toContain('data-delete-account="0"');
  });

  it("lists both addresses of an account, but its name and removal only once", () => {
    const [main, savings] = state.accounts;
    const accounts = [main!, savings!, { ...savings!, name: "Savings (new)", publicKey: "ef".repeat(32) }];
    const html = renderAccountsPage({ ...state, accounts }, null);
    expect(html.split('data-delete-account="1"')).toHaveLength(2);
    expect(html).toMatch(/data-address="(cd){32}"[^>]*aria-current="true"/);
    expect(html).not.toMatch(/data-address="(ef){32}"[^>]*aria-current/);
    expect(renderAccountsPage({ ...state, accounts }, 1).split("data-rename-input")).toHaveLength(2);
  });

  it("says when an account has no address here, and always offers a new one", () => {
    const html = renderAccountsPage({ ...state, publicKey: undefined, accounts: [{ index: 0, name: "Main" }] }, null);
    expect(html).toContain("No address on this network");
    expect(html).toContain("data-add-account-prompt");
  });

  it("edits a name in place", () => {
    const html = renderAccountsPage(state, 1);
    expect(html).toMatch(/data-rename-input="1"[^>]*value="Savings"/);
    expect(html).not.toContain('data-rename-input="0"');
  });
});

describe("contacts page", () => {
  it("shows the whole address of each contact, escaped", () => {
    const html = renderContactsPage([{ id: "c1", name: "<b>Al</b>", address: "ef".repeat(32) }]);
    expect(html).toContain("ef".repeat(32));
    expect(html).not.toContain("<b>Al</b>");
    expect(renderContactsPage([])).toContain("No contacts yet");
  });
});

describe("networks page", () => {
  it("marks the network in use, and edits only the user's own", () => {
    const html = renderNetworksPage(state);
    expect(html).toMatch(/data-switch-network="local"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/data-switch-network="mine"[^>]*aria-pressed="false"/);
    expect(html).toContain('data-edit-network="mine"');
    expect(html).not.toContain('data-edit-network="local"');
    expect(html).not.toContain("<b>Mine</b>");
    expect(html).toContain("HTTP allowed");
    expect(html).toContain("xian-local-1");
  });

  it("lets a holder confirm an older built-in preset and never promises offline signing", () => {
    const preset = { ...state.networkPresets[0]!, chainId: undefined };
    const html = renderNetworksPage({ ...state, networkStatus: "unconfigured", networkPresets: [preset] });
    expect(html).toContain('data-edit-network="local"');
    expect(html).toContain("expected chain ID");
    expect(renderNetworksPage({ ...state, networkStatus: "unreachable" })).toContain("Signing is unavailable");
  });

  it("deletes only a network that was saved before", () => {
    const draft = { name: "Mine", chainId: "", rpcUrl: "", dashboardUrl: "", dollarToken: "con_usd", allowInsecureHttp: true, makeActive: false };
    expect(renderNetworkForm(draft)).toMatch(/id="network-chain-id"[^>]*required/);
    expect(renderNetworkForm(draft)).not.toContain("data-delete-network");
    expect(renderNetworkForm({ ...draft, id: "mine" })).toContain('data-delete-network="mine"');
    expect(renderNetworkForm(draft)).toMatch(/id="network-allow-insecure-http"[^>]*checked/);
    expect(renderNetworkForm(draft)).not.toMatch(/id="network-make-active"[^>]*checked/);
    expect(renderNetworkForm(draft)).toMatch(/id="network-dollar-token"[^>]*value="con_usd"/);
  });
});

it("offers every currency, marks the one in use, and names who gives the rates", () => {
  const html = renderCurrencyPage("EUR");
  expect(html).toMatch(/data-currency-choice="EUR"[^>]*aria-pressed="true"/);
  expect(html).toMatch(/data-currency-choice="JPY"[^>]*aria-pressed="false"/);
  expect(html).toContain("Japanese yen");
  expect(html).toContain("frankfurter.dev");
});

describe("secret pages", () => {
  it("shows a secret only after the password", () => {
    expect(renderSecretPage("phrase", null)).toContain('id="export-password"');
    const phrase = renderSecretPage("phrase", "alpha bravo");
    expect(phrase).not.toContain("export-password");
    expect(phrase).toContain("<li>alpha</li>");
    expect(renderSecretPage("privateKey", "f00d")).toContain("f00d");
    expect(renderSecretPage("privateKey", null)).toContain("data-export-private-key");
  });
});

describe("the other pages", () => {
  it("export and import are separate choices with their own password", () => {
    expect(renderBackupPage()).toContain('id="backup-password"');
    expect(renderBackupPage()).toMatch(/Repeat it[^/]*id="backup-confirm"/);
    expect(renderBackupPage()).toContain('id="import-backup-password"');
  });

  it("removal says what is lost and what brings it back", () => {
    expect(renderRemovePage(true, false)).toContain("recovery phrase");
    expect(renderRemovePage(false, false)).not.toContain("recovery phrase");
    expect(renderRemovePage(true, true)).toContain("not saved");
    // The phrase knows neither: importing it alone left both behind.
    for (const phrase of [true, false]) expect(renderRemovePage(phrase, false)).toContain("except for accounts whose keys you changed and private XIAN");
  });

  it("folds away the backup that replaces the wallet", () => {
    const [saving, replacing] = renderBackupPage().split("<details") as [string, string];
    expect(saving).toContain('id="export-wallet-form"');
    expect(saving).not.toContain("import-wallet-form");
    expect(replacing).toContain('id="import-wallet-form"');
  });

  it("offers a new account or one from a file", () => {
    const html = renderAccountsPage({ accounts: [], activeAccountIndex: 0 } as never, null);
    expect(html).toContain("data-add-account-prompt");
    expect(html).toContain('href="protect.html#file"');
  });
});
