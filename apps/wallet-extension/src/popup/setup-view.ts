import { MIN_WALLET_PASSWORD_LENGTH, truncateAddress, type WalletNetworkPreset } from "@xian-tech/wallet-core";

import { renderAccountSeal } from "../shared/account-seal";
import { MARK, renderSeal } from "../shared/brand";
import { escapeAttribute, escapeHtml } from "../shared/format";
import { ICONS } from "../shared/icons";
import { renderDialog, renderGroup, renderPageHeader, renderRow, rowIcon } from "../shared/ui";

/** The pages shown before there is an unlocked wallet, and right after making one. */

export type SetupForm = "create" | "importMnemonic" | "importPrivateKey" | "importBackup";
export type SetupMode = "welcome" | "import" | SetupForm;

interface FormText {
  title: string;
  lead: string;
  submit: string;
}

const FORM_TEXT: Record<SetupForm, FormText> = {
  create: {
    title: "Create wallet",
    lead: "Your password unlocks the wallet on this device. Next you save a recovery phrase that restores it anywhere.",
    submit: "Create wallet"
  },
  importMnemonic: {
    title: "Recovery phrase",
    lead: "Enter the 12 or 24 words in their order, separated by spaces.",
    submit: "Import recovery phrase"
  },
  importPrivateKey: {
    title: "Private key",
    lead: "Brings back this one account. It has no recovery phrase, so keep the key.",
    submit: "Import private key"
  },
  importBackup: {
    title: "Backup file",
    lead: "Restores accounts, networks and assets from an encrypted backup.",
    submit: "Import backup"
  }
};

export function renderLoadingScreen(): string {
  return `<div class="welcome">${renderSeal("seal-lg is-working")}</div>`;
}

/** Instead of the wallet, when it cannot be opened. */
export function renderProblemScreen(message: string): string {
  return `
    <div class="welcome">
      <span class="watermark" aria-hidden="true">${MARK}</span>
      <div class="welcome-brand" role="alert">
        ${renderSeal("seal-lg")}
        <h1>Your wallet did not open</h1>
        <p class="lead">${escapeHtml(message)}</p>
      </div>
    </div>
  `;
}

export function renderWelcome(): string {
  return `
    <div class="welcome">
      <span class="watermark" aria-hidden="true">${MARK}</span>
      <div class="welcome-brand">
        ${renderSeal("seal-lg is-stamped")}
        <h1>Xian Wallet</h1>
        <p class="lead">Your keys stay on this device, encrypted with your password.</p>
      </div>
      <div class="stack">
        <button type="button" class="button" data-setup-mode="create">Create wallet</button>
        <button type="button" class="button secondary" data-setup-mode="import">I already have a wallet</button>
      </div>
    </div>
  `;
}

export function renderImportChoices(): string {
  const choice = (mode: SetupForm, icon: string, title: string, note: string) =>
    renderRow({
      title,
      note,
      leadHtml: rowIcon(icon),
      endHtml: ICONS.chevronRight,
      attributes: { "data-setup-mode": mode }
    });
  return `
    <div class="page">
      ${renderPageHeader("Import wallet", { "data-setup-mode": "welcome" })}
      <p class="lead">What did you save from your wallet?</p>
      ${renderGroup(
        choice("importMnemonic", ICONS.list, "Recovery phrase", "12 or 24 words") +
          choice("importPrivateKey", ICONS.key, "Private key", "64 characters, one account") +
          choice("importBackup", ICONS.fileLock, "Backup file", "Of a whole wallet or of one account")
      )}
    </div>
  `;
}

const SECRET_FIELDS: Record<SetupForm, string> = {
  create: "",
  importMnemonic: `
    <label>
      Recovery phrase
      <textarea id="setup-mnemonic" class="mono" rows="4" placeholder="word word word …" required autocomplete="off" autocapitalize="off" spellcheck="false"></textarea>
    </label>`,
  importPrivateKey: `
    <label>
      Private key
      <input id="setup-private-key" class="mono" placeholder="64 hexadecimal characters" required autocomplete="off" spellcheck="false" />
    </label>`,
  importBackup: `
    <label class="file-field">
      Backup file
      <input id="setup-backup-file" type="file" accept=".json,application/json" />
    </label>
    <label>
      Or paste its contents
      <textarea id="setup-backup-json" class="mono" rows="4" placeholder='{"kind":"xian-wallet-backup", …}' spellcheck="false" autocomplete="off" required></textarea>
    </label>`
};

function renderPasswordFields(form: SetupForm): string {
  if (form === "importBackup") {
    return `
      <label>
        Backup password
        <input id="setup-password" type="password" required autocomplete="current-password" />
      </label>
    `;
  }
  return `
    <label>
      Password
      <input id="setup-password" type="password" placeholder="At least ${MIN_WALLET_PASSWORD_LENGTH} characters" required autocomplete="new-password" />
    </label>
    <label>
      Repeat it
      <input id="setup-confirm" type="password" required autocomplete="new-password" />
    </label>
  `;
}

/** How far a new wallet is: password, then recovery phrase. */
function renderStage(step: 1 | 2): string {
  return `<p class="stage">Step ${step} of 2</p>`;
}

/** `forAccountFile`: the wallet is made to hold the account of a file that was chosen before. */
export function renderSetupForm(form: SetupForm, forAccountFile = false): string {
  const text = FORM_TEXT[form];
  return `
    <form id="setup-form" class="page">
      ${renderPageHeader(text.title, { "data-setup-mode": form === "create" ? "welcome" : "import" })}
      ${form === "create" ? renderStage(1) : ""}
      ${forAccountFile ? `<p class="banner">Your file holds one account, not a whole wallet. First you create the wallet it goes into. Then you open the file.</p>` : ""}
      <p class="lead">${text.lead}</p>
      ${SECRET_FIELDS[form]}
      ${renderPasswordFields(form)}
      <footer class="page-actions">
        <button type="submit" class="button">${text.submit}</button>
      </footer>
    </form>
  `;
}

/** What a network is called that got no name. */
export function nodeName(rpcUrl: string): string {
  return URL.canParse(rpcUrl) ? new URL(rpcUrl).hostname : "";
}

/** After the setup, when no network answers. A wallet works without one, so this can wait. `tried` is the one that didn't. */
export function renderConnectScreen(tried?: Pick<WalletNetworkPreset, "name" | "rpcUrl" | "chainId" | "dashboardUrl" | "allowInsecureHttp">): string {
  const filled = (text = "") => `value="${escapeAttribute(text)}"`;
  return `
    <form id="connect-form" class="page">
      <h1 class="page-title">Connect to a network</h1>
      <p class="lead">Your wallet is ready, but no network answers yet. Enter the address of a node. You get it from the people who run the network.</p>
      <label>
        Node address
        <input id="connect-rpc-url" ${filled(tried?.rpcUrl)} type="url" class="mono" placeholder="https://…" required autocomplete="off" spellcheck="false" />
      </label>
      <details id="connect-more" class="disclosure">
        <summary>More settings</summary>
        <div class="stack">
          <label>
            Name
            <input id="connect-name" ${filled(tried && tried.name !== nodeName(tried.rpcUrl) ? tried.name : "")} placeholder="How the wallet calls the network" />
          </label>
          <label>
            Expected chain ID
            <input id="connect-chain-id" ${filled(tried?.chainId)} class="mono" placeholder="Optional" autocomplete="off" spellcheck="false" />
          </label>
          <label>
            Block explorer
            <input id="connect-dashboard-url" ${filled(tried?.dashboardUrl)} type="url" class="mono" placeholder="Optional, https://…" autocomplete="off" spellcheck="false" />
          </label>
          <label class="check">
            <input id="connect-allow-insecure-http" type="checkbox" ${tried?.allowInsecureHttp ? "checked" : ""} />
            <span>Allow HTTP data transfers</span>
          </label>
        </div>
      </details>
      <footer class="page-actions">
        <button type="button" class="button secondary" data-connect-later>Later</button>
        <button type="submit" class="button">Connect</button>
      </footer>
    </form>
  `;
}

/** The words of a recovery phrase, numbered: their order is part of the secret. */
export function renderPhraseWords(phrase: string, covered: boolean): string {
  const words = phrase.trim().split(/\s+/);
  return `
    <div class="phrase-frame">
      <ol class="recovery-phrase${covered ? " is-covered" : ""}">
        ${words.map((word) => `<li>${escapeHtml(word)}</li>`).join("")}
      </ol>
      ${covered ? `<button type="button" class="phrase-cover" data-uncover-phrase>${ICONS.eye}<span>Show the words</span></button>` : ""}
    </div>
  `;
}

export function renderPhraseScreen(phrase: string, uncovered: boolean): string {
  return `
    <div class="page">
      ${renderStage(2)}
      <h1 class="page-title">Save your recovery phrase</h1>
      <p class="lead">You need these words if you lose this device or forget your password. Write them down in order and never share them.</p>
      ${renderPhraseWords(phrase, !uncovered)}
      ${uncovered ? `<button type="button" class="button quiet" data-copy-secret="${escapeAttribute(phrase)}">${ICONS.copy} Copy</button>` : ""}
      <footer class="page-actions">
        <button type="button" class="button secondary" data-phrase-later>Later</button>
        <button type="button" class="button" data-phrase-saved ${uncovered ? "" : "disabled"}>I saved it</button>
      </footer>
    </div>
  `;
}

export function renderLockScreen(wallet: { address: string; banner: string; confirmRemoval: boolean }): string {
  return `
    <div class="welcome">
      <span class="watermark" aria-hidden="true">${MARK}</span>
      <div class="welcome-brand">
        ${renderSeal("seal-lg")}
        <h1>Xian Wallet</h1>
        <p class="lead">${escapeHtml(wallet.banner)}</p>
        ${wallet.address ? `<span class="chip">${renderAccountSeal(wallet.address)}<span class="mono">${escapeHtml(truncateAddress(wallet.address))}</span></span>` : ""}
      </div>
      <form id="unlock-form" class="stack">
        <label>
          Password
          <input id="unlock-password" type="password" required autofocus autocomplete="current-password" />
        </label>
        <button type="submit" class="button">Unlock</button>
        <button type="button" class="button quiet" data-lock-remove-wallet>Forgot your password?</button>
      </form>
    </div>
    ${wallet.confirmRemoval
      ? renderDialog({
          id: "remove-locked-title",
          title: "Start over?",
          copy: "Nobody can reset your password. You can remove this wallet and import it again with your recovery phrase, private key or backup file. Without one of them the funds are lost. Accounts whose keys you changed and private XIAN come back only from a backup file.",
          actions: [
            { label: "Cancel", className: "secondary", attributes: { "data-lock-cancel-remove": true } },
            { label: "Remove", className: "danger", attributes: { "data-lock-confirm-remove": true } }
          ]
        })
      : ""}
  `;
}
