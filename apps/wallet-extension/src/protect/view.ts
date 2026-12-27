import { upgradeNotice } from "@xian-tech/client";
import { MIN_WALLET_PASSWORD_LENGTH, truncateAddress, type WalletUpgrade } from "@xian-tech/wallet-core";

import { escapeAttribute, escapeHtml } from "../shared/format";
import { renderSeal } from "../shared/brand";
import { renderCard, renderSummaryRow } from "../shared/ui";

/** What the page "Protect your account" shows. `name` is that of the account in the wallet. */
export type ProtectModel =
  | { view: "loading" | "empty" | "locked" }
  | { view: "problem"; message: string }
  | { view: "account"; name: string; upgrade: WalletUpgrade };

export interface ProtectPage {
  title: string;
  lead: string;
  bodyHtml: string;
}

const PROTECT = "Protect your account";

export function protectPage(model: ProtectModel): ProtectPage {
  switch (model.view) {
    case "loading":
      return { title: PROTECT, lead: "Checking your account…", bodyHtml: "" };
    case "empty":
      return { title: PROTECT, lead: "There is no wallet in this browser yet. Open Xian Wallet and import your private key, recovery phrase or backup file first.", bodyHtml: "" };
    case "locked":
      return { title: PROTECT, lead: "Unlock your wallet to go on. Nothing you did here is lost.", bodyHtml: renderUnlock() };
    case "problem":
      return {
        title: PROTECT,
        lead: "The wallet can't tell how your account stands right now. Nothing is lost.",
        bodyHtml: `<p class="banner banner-warning">${escapeHtml(model.message)}</p>${button("again", "Try again")}`
      };
    case "account":
      return accountPage(model.name, model.upgrade);
  }
}

function accountPage(name: string, upgrade: WalletUpgrade): ProtectPage {
  const notice = upgradeNotice(upgrade);
  switch (upgrade.state) {
    case "none":
      return { title: PROTECT, lead: "There is nothing to do. Accounts on this network keep their keys.", bodyHtml: "" };
    case "done":
      return donePage(name, upgrade);
    case "sent":
      return { title: notice!.title, lead: `${notice!.text} You can close this page and look again later: nothing gets lost.`, bodyHtml: renderAccount(name, upgrade) + `<div class="working">${renderSeal("seal-lg is-working")}</div>` };
    case "open":
      return upgrade.missing === null ? stepsPage(name, upgrade) : poorPage(name, upgrade);
    case "elsewhere":
      return { title: notice!.title, lead: notice!.text, bodyHtml: renderAccount(name, upgrade) + renderOthers(upgrade) + `<p>You can open the file in the wallet, under Settings, Encrypted backup.</p>` };
    default:
      return { title: notice!.title, lead: notice!.text, bodyHtml: renderAccount(name, upgrade) + renderOthers(upgrade) };
  }
}

type Open = Extract<WalletUpgrade, { state: "open" }>;

function renderAccount(name: string, upgrade: WalletUpgrade, rowsHtml = ""): string {
  return renderCard("", renderSummaryRow(name, truncateAddress(upgrade.publicKey), { monospace: true, title: upgrade.publicKey }) + rowsHtml);
}

function xian(amount: string): string {
  return `${amount} XIAN`;
}

function poorPage(name: string, upgrade: Open): ProtectPage {
  return {
    title: PROTECT,
    lead: `Your account needs new keys before it can send. This costs ${xian(upgrade.cost)}, and the account has too little.`,
    bodyHtml: `
      ${renderAccount(name, upgrade, renderSummaryRow("Balance", xian(upgrade.balance)) + renderSummaryRow("Cost", xian(upgrade.cost)) + renderSummaryRow("Missing", xian(upgrade.missing!), { tone: "warning" }))}
      <section class="s-card stack">
        <h2>Get ${escapeHtml(xian(upgrade.missing!))}</h2>
        <p>Ask somebody to send at least this much to your address. This page goes on as soon as it arrives.</p>
        <p class="mono" id="address">${escapeHtml(upgrade.publicKey)}</p>
        ${button("copy", "Copy address")}
      </section>
      ${renderOthers(upgrade)}`
  };
}

/** The three steps. Those behind the holder are closed, those ahead can't be used yet. */
function stepsPage(name: string, upgrade: Open): ProtectPage {
  const saved = upgrade.keys === "saved";
  return {
    title: PROTECT,
    lead: "Your account comes from the old network and needs new keys before it can send. You do this once. It takes a few minutes, and you can stop at any time and go on later.",
    bodyHtml: `
      ${renderAccount(name, upgrade, renderSummaryRow("Balance", xian(upgrade.balance)))}
      ${renderOthers(upgrade)}
      <ol class="steps">
        ${renderStep(1, "Save your backup", saved, `
          <p>The file holds your new keys. Afterwards it is <strong>the only way back</strong> to this account: your old private key or recovery phrase no longer opens it, and nobody can reset the password.</p>
          <form id="save" class="stack">
            <label>Password for the file
              <input id="new-password" type="password" autocomplete="new-password" required minlength="${MIN_WALLET_PASSWORD_LENGTH}" placeholder="At least ${MIN_WALLET_PASSWORD_LENGTH} characters" />
            </label>
            <label>Repeat it
              <input id="new-password-again" type="password" autocomplete="new-password" required />
            </label>
            <button type="submit" class="button">${upgrade.keys === "none" ? "Save backup file" : "Save the file again"}</button>
          </form>
          <p class="hint">Copy the file to a second place, for example a USB stick, and write the password down somewhere else.</p>`)}
        ${renderStep(2, "Check that it opens", saved, `
          <p>Choose the file you just saved. The wallet opens it with your password, so you know that both are right.</p>
          <form id="check" class="stack">
            <label class="file-field">The saved file
              <input id="file" type="file" accept=".json,application/json" required />
            </label>
            <label>Its password
              <input id="file-password" type="password" autocomplete="off" required />
            </label>
            <button type="submit" class="button" ${upgrade.keys === "none" ? "disabled" : ""}>Check the file</button>
          </form>`)}
        ${renderStep(3, PROTECT, false, `
          <ul class="facts">
            <li>It costs <strong>${escapeHtml(xian(upgrade.cost))}</strong>. ${escapeHtml(xian(upgrade.left!))} stay in your account.</li>
            <li><strong>It can't be undone.</strong> Afterwards your old key or recovery phrase can do nothing with this account.</li>
            <li>Whoever has your old key could do this before you, and the account would be theirs. So don't wait.</li>
          </ul>
          <button type="button" class="button sign" data-do="send" ${saved ? "" : "disabled"}>Protect account for ${escapeHtml(xian(upgrade.cost))}</button>`)}
      </ol>`
  };
}

function renderStep(number: number, title: string, done: boolean, bodyHtml: string): string {
  return `
    <li class="step${done ? " is-done" : ""}">
      <span class="step-number" aria-hidden="true">${done ? "✓" : number}</span>
      ${done
        ? `<details id="step-${number}" class="step-done"><summary>${escapeHtml(title)} <span class="sr-only">(done)</span></summary><div class="stack">${bodyHtml}</div></details>`
        : `<div class="stack"><h2>${escapeHtml(title)}</h2>${bodyHtml}</div>`}
    </li>`;
}

function donePage(name: string, upgrade: WalletUpgrade): ProtectPage {
  return {
    title: "Your account is protected",
    lead: "Your wallet uses the new keys from now on. You can send, swap and use sites again.",
    bodyHtml: `
      ${renderAccount(name, upgrade)}
      <p class="banner">Keep the backup file and its password. Older backups, your old private key and your recovery phrase don't open this account anymore.</p>
      ${renderOthers(upgrade)}`
  };
}

function renderOthers({ others }: WalletUpgrade): string {
  if (others.length === 0) return "";
  const names = others.map((name) => `<strong>${escapeHtml(name)}</strong>`).join(", ");
  return `<p class="banner banner-warning" id="others">You have more accounts from the old network: ${names}. Each needs this step of its own. Choose the next one in the wallet, then open this page again.</p>`;
}

function renderUnlock(): string {
  return `
    <form id="unlock" class="stack">
      <label>Password of the wallet
        <input id="unlock-password" type="password" autocomplete="current-password" required autofocus />
      </label>
      <button type="submit" class="button">Unlock</button>
    </form>`;
}

function button(action: string, label: string): string {
  return `<button type="button" class="button secondary" data-do="${escapeAttribute(action)}">${escapeHtml(label)}</button>`;
}
