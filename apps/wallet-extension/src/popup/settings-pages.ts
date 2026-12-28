import { FIAT_CURRENCIES, type FiatCurrency } from "@xian-tech/client";
import { MIN_WALLET_PASSWORD_LENGTH, type PopupState } from "@xian-tech/wallet-core";

import { renderAccountSeal } from "../shared/account-seal";
import { escapeAttribute, escapeHtml } from "../shared/format";
import { ICONS } from "../shared/icons";
import type { PopupRuntimeState } from "../shared/messages";
import {
  renderCard,
  renderEmpty,
  renderGroup,
  renderIconButton,
  renderPageHeader,
  renderRow,
  renderSummaryRow,
  rowIcon
} from "../shared/ui";
import { NO_ADDRESS, isActiveAccount, renderAddAccount, switchAttributes } from "./shell-view";
import { SETTINGS_TITLES, type SettingsPage } from "./settings";
import { renderPhraseWords } from "./setup-view";

export interface Contact {
  id: string;
  name: string;
  address: string;
}

export interface NetworkDraft {
  id?: string;
  name: string;
  chainId: string;
  rpcUrl: string;
  dashboardUrl: string;
  dollarToken: string;
  allowInsecureHttp: boolean;
  makeActive: boolean;
}

export function renderSettingsPage(page: SettingsPage, bodyHtml: string, headerEndHtml = ""): string {
  return `
    <div class="page">
      ${renderPageHeader(SETTINGS_TITLES[page], { "data-settings-back": true }, headerEndHtml)}
      ${bodyHtml}
    </div>
  `;
}

function renderRenameForm(account: PopupState["accounts"][number]): string {
  return `
    <form class="row row-edit" data-rename-form="${account.index}">
      ${renderAccountSeal(account.publicKey ?? "")}
      <input data-rename-input="${account.index}" value="${escapeAttribute(account.name)}" aria-label="Account name" maxlength="40" required />
      <button type="submit" class="button small">Save</button>
      <button type="button" class="button small quiet" data-cancel-rename>Cancel</button>
    </form>
  `;
}

export function renderAccountsPage(state: PopupRuntimeState, renaming: number | null): string {
  const rows = state.accounts.map((account, place) => {
    // The new address of an account comes right after its old one. Name and removal belong to both.
    const second = state.accounts[place - 1]?.index === account.index;
    if (account.index === renaming && !second) {
      return renderRenameForm(account);
    }
    return renderRow({
      title: account.name,
      note: account.publicKey ?? NO_ADDRESS,
      noteMono: Boolean(account.publicKey),
      leadHtml: renderAccountSeal(account.publicKey ?? ""),
      endHtml: isActiveAccount(state, account) ? `<span class="row-check">${ICONS.check}</span>` : "",
      attributes: switchAttributes(state, account),
      actionsHtml: second ? "" :
        renderIconButton(`Rename ${account.name}`, ICONS.pencil, { "data-start-rename": account.index }) +
        (account.index === 0
          ? ""
          : renderIconButton(`Remove ${account.name}`, ICONS.trash, { "data-delete-account": account.index }))
    });
  });
  return renderSettingsPage(
    "accounts",
    `${renderGroup(rows.join(""))}${renderGroup(renderAddAccount())}<p class="hint">An account that you add is free and ready at once. Your recovery phrase brings it back.</p>`
  );
}

export function renderContactsPage(contacts: Contact[]): string {
  const rows = contacts.map((contact) =>
    renderRow({
      title: contact.name,
      note: contact.address,
      noteMono: true,
      tag: "div",
      className: "row-wrap",
      leadHtml: renderAccountSeal(contact.address),
      actionsHtml: renderIconButton(`Remove ${contact.name}`, ICONS.trash, { "data-delete-contact": contact.id })
    })
  );
  return renderSettingsPage(
    "contacts",
    `
      ${rows.length > 0
        ? renderGroup(rows.join(""))
        : renderEmpty(ICONS.contacts, "No contacts yet", "Save the addresses you send to, so you can pick them by name.")}
      <form id="add-contact-form" class="s-card stack">
        <h2 class="s-card-title">New contact</h2>
        <label>Name <input id="contact-name" required placeholder="e.g. Alice" /></label>
        <label>Address <input id="contact-address" class="mono" required placeholder="Wallet address" autocomplete="off" spellcheck="false" /></label>
        <button type="submit" class="button secondary">Save contact</button>
      </form>
    `
  );
}

function renderNetwork(preset: PopupState["networkPresets"][number], active: boolean): string {
  return renderRow({
    title: preset.name,
    note: preset.rpcUrl,
    noteMono: true,
    attention: preset.allowInsecureHttp ? "HTTP allowed" : undefined,
    leadHtml: rowIcon(ICONS.network),
    endHtml: active ? `<span class="row-check">${ICONS.check}</span>` : "",
    attributes: { "data-switch-network": preset.id, "aria-pressed": String(active) },
    actionsHtml: preset.builtin
      ? undefined
      : renderIconButton(`Edit ${preset.name}`, ICONS.pencil, { "data-edit-network": preset.id })
  });
}

const NETWORK_STATUS: Record<PopupState["networkStatus"], { label: string; bannerHtml: string }> = {
  ready: { label: "Connected", bannerHtml: "" },
  unreachable: {
    label: "RPC unreachable",
    bannerHtml: `<div class="banner banner-warning">The RPC endpoint does not answer. Signing uses the chain ID saved here, without checking it against the node.</div>`
  },
  mismatch: {
    label: "Wrong chain",
    bannerHtml: `<div class="banner banner-danger">The node runs a different chain than this network expects. Check the RPC URL and the chain ID before you approve anything.</div>`
  }
};

export function renderNetworksPage(state: PopupRuntimeState): string {
  const status = NETWORK_STATUS[state.networkStatus];
  return renderSettingsPage(
    "networks",
    `
      ${status.bannerHtml}
      ${renderGroup(state.networkPresets.map((preset) => renderNetwork(preset, preset.id === state.activeNetworkId)).join(""))}
      ${renderGroup(renderRow({ title: "Add network", leadHtml: rowIcon(ICONS.plus), attributes: { "data-new-network": true } }))}
      ${renderCard(
        "Current network",
        renderSummaryRow("Status", status.label) +
          renderSummaryRow("Chain ID", state.chainId ?? "Unknown", { monospace: true })
      )}
    `
  );
}

export function renderNetworkForm(draft: NetworkDraft): string {
  return `
    <form id="network-form" class="page">
      ${renderPageHeader(draft.id ? "Edit network" : "Add network", { "data-cancel-network": true })}
      <label>
        Name
        <input id="network-name" value="${escapeAttribute(draft.name)}" required />
      </label>
      <label>
        RPC URL
        <input id="network-rpc-url" class="mono" value="${escapeAttribute(draft.rpcUrl)}" required spellcheck="false" />
      </label>
      <label>
        Expected chain ID
        <input id="network-chain-id" class="mono" value="${escapeAttribute(draft.chainId)}" placeholder="Optional, e.g. xian-local-1" spellcheck="false" />
      </label>
      <label>
        Dashboard URL
        <input id="network-dashboard-url" class="mono" value="${escapeAttribute(draft.dashboardUrl)}" placeholder="Optional, for the block explorer" spellcheck="false" />
      </label>
      <label>
        Dollar token
        <input id="network-dollar-token" class="mono" value="${escapeAttribute(draft.dollarToken)}" placeholder="Optional, e.g. con_usd" spellcheck="false" />
        <span class="hint">The contract of a token worth one US dollar. Its DEX pool with XIAN gives the price of your balance, so only use a token you trust.</span>
      </label>
      <label class="check">
        <input id="network-allow-insecure-http" type="checkbox" ${draft.allowInsecureHttp ? "checked" : ""} />
        <span>Allow HTTP data transfers</span>
      </label>
      <label class="check">
        <input id="network-make-active" type="checkbox" ${draft.makeActive ? "checked" : ""} />
        <span>Use this network now</span>
      </label>
      ${draft.id ? `<button type="button" class="button quiet danger-text" data-delete-network="${escapeAttribute(draft.id)}">Delete network</button>` : ""}
      <footer class="page-actions">
        <button type="button" class="button secondary" data-cancel-network>Cancel</button>
        <button type="submit" class="button">Save</button>
      </footer>
    </form>
  `;
}

export function renderCurrencyPage(current: FiatCurrency): string {
  const rows = (Object.keys(FIAT_CURRENCIES) as FiatCurrency[]).map((currency) =>
    renderRow({
      title: FIAT_CURRENCIES[currency].name,
      note: currency,
      endHtml: currency === current ? `<span class="row-check">${ICONS.check}</span>` : "",
      attributes: { "data-currency-choice": currency, "aria-pressed": String(currency === current) }
    })
  );
  return renderSettingsPage(
    "currency",
    `
      <p class="lead">Click your balance on the home page to see it in this currency. The price comes from the DEX of your network, exchange rates from frankfurter.dev.</p>
      ${renderGroup(rows.join(""))}
    `
  );
}

const SECRET_TEXT = {
  phrase: {
    lead: "Whoever has these words controls every account in this wallet. Make sure nobody can see your screen.",
    submit: "Show recovery phrase",
    attribute: "data-export-mnemonic"
  },
  privateKey: {
    lead: "Whoever has this key controls the account you are using now. Make sure nobody can see your screen.",
    submit: "Show private key",
    attribute: "data-export-private-key"
  }
} as const;

export function renderSecretPage(kind: keyof typeof SECRET_TEXT, secret: string | null): string {
  const text = SECRET_TEXT[kind];
  if (secret === null) {
    return renderSettingsPage(
      kind,
      `
        <p class="lead">${text.lead}</p>
        <form id="export-form" class="stack" ${text.attribute}>
          <label>
            Password
            <input id="export-password" type="password" required autocomplete="current-password" />
          </label>
          <button type="submit" class="button">${text.submit}</button>
        </form>
      `
    );
  }
  return renderSettingsPage(
    kind,
    `
      ${kind === "phrase" ? renderPhraseWords(secret, false) : `<div class="secret mono">${escapeHtml(secret)}</div>`}
      <p class="hint">Write it down and keep it offline. The clipboard can be read by other programs.</p>
      <footer class="page-actions">
        <button type="button" class="button secondary" data-copy-secret="${escapeAttribute(secret)}">${ICONS.copy} Copy</button>
        <button type="button" class="button" data-hide-secrets>${kind === "phrase" ? "I saved it" : "Done"}</button>
      </footer>
    `
  );
}

export function renderBackupPage(): string {
  return renderSettingsPage(
    "backup",
    `
      <form id="export-wallet-form" class="s-card stack">
        <h2 class="s-card-title">Export</h2>
        <p class="muted">Saves accounts, networks and assets to a file that only this password opens. Contacts are not included.</p>
        <label>
          Backup password
          <input id="backup-password" type="password" placeholder="At least ${MIN_WALLET_PASSWORD_LENGTH} characters" required autocomplete="new-password" />
        </label>
        <label>
          Repeat it
          <input id="backup-confirm" type="password" required autocomplete="new-password" />
        </label>
        <button type="submit" class="button">Export backup</button>
      </form>
      <form id="import-wallet-form" class="s-card stack">
        <h2 class="s-card-title">Import</h2>
        <p class="muted">Replaces this wallet with the one in the file.</p>
        <label class="file-field">
          Backup file
          <input id="import-backup-file" type="file" accept=".json,application/json" />
        </label>
        <label>
          Or paste its contents
          <textarea id="import-backup-json" class="mono" rows="3" spellcheck="false" autocomplete="off" required></textarea>
        </label>
        <label>
          Password of that backup
          <input id="import-backup-password" type="password" required autocomplete="off" />
        </label>
        <button type="submit" class="button secondary" data-confirm-import-backup>Import backup</button>
      </form>
    `
  );
}

export function renderRemovePage(hasRecoveryPhrase: boolean, phraseUnsaved: boolean): string {
  const way = hasRecoveryPhrase ? "recovery phrase" : "private key";
  return renderSettingsPage(
    "remove",
    `
      <div class="banner banner-danger">
        <p>This deletes the wallet and all its accounts from this browser. A backup file brings them back. Your ${way} does too, except for accounts whose keys you changed and private XIAN.</p>
        ${phraseUnsaved ? "<p><strong>You have not saved your recovery phrase yet.</strong></p>" : ""}
      </div>
      <footer class="page-actions">
        <button type="button" class="button secondary" data-settings-back>Cancel</button>
        <button type="button" class="button danger" data-confirm-remove>Remove wallet</button>
      </footer>
    `
  );
}

function renderStep(number: number, title: string, bodyHtml: string): string {
  return `
    <li class="step">
      <span class="step-number" aria-hidden="true">${number}</span>
      <div class="stack">
        <h2>${title}</h2>
        ${bodyHtml}
      </div>
    </li>
  `;
}

/**
 * Hybrid (post-quantum) account keys: four steps in their order, and what comes
 * after them folded away. The current credential is only asked for when the
 * chosen operation replaces keys (see bindHybridOperation in the popup).
 */
export function renderHybridPage(address: string): string {
  return renderSettingsPage(
    "hybrid",
    `
      <p class="lead">Protect an account with a second, quantum-resistant key. Its keys live in a master backup that you keep offline.</p>
      <ol class="steps">
        ${renderStep(1, "Prepare new keys", `
          <label>What do you want to do?
            <select id="account-operation">
              <option value="enroll">Give this account new keys</option>
              <option value="rotate">Replace active and recovery keys</option>
              <option value="recover">Recover with a master backup</option>
            </select>
          </label>
          <label>Account address <input id="account-sender" class="mono" value="${escapeAttribute(address)}" spellcheck="false" /></label>
          <div class="stack" data-current-credential hidden>
            <label class="file-field">Current backup file <input id="account-authority" type="file" accept=".json" /></label>
            <p class="hint">The master backup of the account, or the file you saved under “Protect your account”.</p>
            <label>Its password <input id="account-old-password" type="password" autocomplete="off" /></label>
          </div>
          <button type="button" class="button secondary" data-account-action="begin">Prepare keys</button>
        `)}
        ${renderStep(2, "Save the master backup", `
          <label>New backup password <input id="account-password" type="password" autocomplete="new-password" placeholder="At least 12 characters" /></label>
          <button type="button" class="button secondary" data-account-action="export">Save master backup</button>
          <p class="hint">It can spend and recover the account. Keep the file offline and its password somewhere else.</p>
        `)}
        ${renderStep(3, "Check that it opens", `
          <label class="file-field">The file you just saved <input id="account-master" type="file" accept=".json" /></label>
          <button type="button" class="button secondary" data-account-action="verify">Verify backup</button>
        `)}
        ${renderStep(4, "Submit to the network", `
          <button type="button" class="button sign" data-account-action="submit" disabled>Submit</button>
          <p class="hint">Keep old and new backups until the change is confirmed.</p>
        `)}
      </ol>
      <p id="account-result" class="banner" role="status"></p>
      <details id="hybrid-after" class="disclosure">
        <summary>After submitting</summary>
        <div class="stack">
          <button type="button" class="button secondary" data-account-action="status">Check confirmed account</button>
          <button type="button" class="button secondary" data-account-action="activate">Use confirmed account</button>
          <button type="button" class="button secondary" data-account-action="retry">Send saved transaction again</button>
          <button type="button" class="button secondary" data-account-action="archive">Archive failed attempt</button>
          <p class="hint">Archiving does not cancel a transaction that was already sent. Its keys stay in this wallet in case it is confirmed later.</p>
        </div>
      </details>
      <details id="hybrid-restore" class="disclosure">
        <summary>Restore on this device</summary>
        <div class="stack">
          <p class="hint">Connect to the account's network first, then open its master backup, the file you saved under “Protect your account”, or an active credential file to restore spending only.</p>
          <label class="file-field">Backup file <input id="restore-authority" type="file" accept=".json" /></label>
          <label>Its password <input id="restore-password" type="password" autocomplete="off" /></label>
          <button type="button" class="button secondary" data-account-action="restore">Restore account</button>
        </div>
      </details>
    `
  );
}
