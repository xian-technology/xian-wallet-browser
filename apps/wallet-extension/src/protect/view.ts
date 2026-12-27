import { KEY_CHANGE_TEXT, upgradeNotice, type NewKeysOpen } from "@xian-tech/client";
import { MIN_WALLET_PASSWORD_LENGTH, truncateAddress, type WalletKeyChange, type WalletUpgrade } from "@xian-tech/wallet-core";

import { escapeAttribute, escapeHtml } from "../shared/format";
import { renderSeal } from "../shared/brand";
import { renderCard, renderSummaryRow } from "../shared/ui";

/** What the page for new keys shows: for an old account, or for one whose phrase somebody saw. `name` is that of the account in the wallet. */
export type ProtectModel =
  | { view: "loading" | "empty" | "locked" }
  | { view: "problem"; message: string }
  | { view: "account"; name: string; upgrade: WalletUpgrade }
  | { view: "keys"; name: string; change: WalletKeyChange };

export interface ProtectPage {
  title: string;
  lead: string;
  bodyHtml: string;
}

const PROTECT = "Protect your account";
export const CHANGE = "Change the keys";
const NEW_WALLET_GUIDE = "https://docs.xian.technology/concepts/create-account#if-somebody-saw-your-words";

/** `title` stands on the page while the wallet can't say more. */
export function protectPage(model: ProtectModel, title = PROTECT): ProtectPage {
  switch (model.view) {
    case "loading":
      return { title, lead: "Checking your account…", bodyHtml: "" };
    case "empty":
      return { title, lead: "There is no wallet in this browser yet. Open Xian Wallet and import your private key, recovery phrase or backup file first.", bodyHtml: "" };
    case "locked":
      return { title, lead: "Unlock your wallet to go on. Nothing you did here is lost.", bodyHtml: renderUnlock() };
    case "problem":
      return {
        title,
        lead: "The wallet can't tell how your account stands right now. Nothing is lost.",
        bodyHtml: `<p class="banner banner-warning">${escapeHtml(model.message)}</p>${button("again", "Try again")}`
      };
    case "account":
      return accountPage(model.name, model.upgrade);
    case "keys":
      return keysPage(model.name, model.change);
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
      return sentPage(name, upgrade);
    case "open":
      return openPage(name, upgrade, UPGRADE_WORDS, renderOthers(upgrade));
    case "elsewhere":
      return { title: notice!.title, lead: notice!.text, bodyHtml: renderAccount(name, upgrade) + renderOthers(upgrade) + `<p>You can open the file in the wallet, under Settings, Encrypted backup.</p>` };
    case "replaced":
      return replacedPage(name, upgrade, renderOthers(upgrade));
    default:
      return { title: notice!.title, lead: notice!.text, bodyHtml: renderAccount(name, upgrade) + renderOthers(upgrade) };
  }
}

function keysPage(name: string, change: WalletKeyChange): ProtectPage {
  switch (change.state) {
    case "sent":
      return sentPage(name, change);
    case "open":
      return openPage(name, change, CHANGE_WORDS, `<p class="banner banner-warning">${KEY_CHANGE_TEXT.others}</p>${renderGuide()}`);
    case "replaced":
      return replacedPage(name, change);
    case "changed":
      return { title: "This account has other keys", lead: KEY_CHANGE_TEXT.changed, bodyHtml: `${renderAccount(name, change)}<p class="banner">${KEY_CHANGE_TEXT.others}</p>${renderKeysHint()}` };
    case "unused":
      return { title: CHANGE, lead: KEY_CHANGE_TEXT.unused, bodyHtml: renderAccount(name, change) + renderGuide() };
    case "not_from_phrase":
      return { title: CHANGE, lead: KEY_CHANGE_TEXT.notFromPhrase, bodyHtml: renderAccount(name, change) + renderKeysHint() };
  }
}

type Account = { publicKey: string };
type Open = Account & NewKeysOpen;

function sentPage(name: string, account: Account): ProtectPage {
  const { title, text } = upgradeNotice({ state: "sent" })!;
  return { title, lead: `${text} You can close this page and look again later: nothing gets lost.`, bodyHtml: renderAccount(name, account) + `<div class="working">${renderSeal("seal-lg is-working")}</div>` };
}

/** The recovery phrase is here, the keys are in a file: opened here, the account works again in its place. */
function replacedPage(name: string, account: Account, noticeHtml = ""): ProtectPage {
  const { title, text } = upgradeNotice({ state: "replaced" })!;
  return {
    title,
    lead: text,
    bodyHtml: `
      ${renderAccount(name, account)}
      <form id="open" class="stack">
        ${renderFileFields("The backup file")}
        <button type="submit" class="button">Open the file</button>
      </form>
      ${noticeHtml}`
  };
}

function renderFileFields(label: string): string {
  return `
            <label class="file-field">${label}
              <input id="file" type="file" accept=".json,application/json" required />
            </label>
            <label>Its password
              <input id="file-password" type="password" autocomplete="off" required />
            </label>`;
}

function renderGuide(): string {
  return `<p><a href="${NEW_WALLET_GUIDE}" target="_blank" rel="noopener">How to move everything to a new wallet</a></p>`;
}

function renderKeysHint(): string {
  return `<p>With the backup file of an account you change its keys in the wallet, under Settings, Hybrid account keys.</p>`;
}

function renderAccount(name: string, account: Account, rowsHtml = ""): string {
  return renderCard("", renderSummaryRow(name, truncateAddress(account.publicKey), { monospace: true, title: account.publicKey }) + rowsHtml);
}

function xian(amount: string): string {
  return `${amount} XIAN`;
}

/** What the three steps say, for each reason to take them. */
interface Words {
  title: string;
  why: string;
  lead: string;
  afterwards: string;
  facts: string[];
  /** The button of the last step, without the cost, and what it does. */
  button: string;
  action: string;
  /** Which form opens the saved file again, and which one saves it. */
  save: string;
  check: string;
}
const UPGRADE_WORDS: Words = {
  title: PROTECT,
  why: "Your account needs new keys before it can send.",
  lead: "Your account comes from the old network and needs new keys before it can send. You do this once. It takes a few minutes, and you can stop at any time and go on later.",
  afterwards: "your old private key or recovery phrase no longer opens it",
  facts: [
    "<strong>It can't be undone.</strong> Afterwards your old key or recovery phrase can do nothing with this account.",
    "Whoever has your old key could do this before you, and the account would be theirs. So don't wait."
  ],
  button: "Protect account",
  action: "send",
  save: "save",
  check: "check"
};
const CHANGE_WORDS: Words = {
  title: CHANGE,
  why: KEY_CHANGE_TEXT.advice,
  lead: KEY_CHANGE_TEXT.advice,
  afterwards: "your recovery phrase no longer opens it",
  facts: [
    "<strong>It can't be undone.</strong> Afterwards your recovery phrase can do nothing with this account.",
    "Whoever has your recovery phrase could do this before you, and the account would be theirs. So don't wait."
  ],
  button: "Change keys",
  action: "sendKeys",
  save: "saveKeys",
  check: "checkKeys"
};

function openPage(name: string, open: Open, words: Words, noticeHtml: string): ProtectPage {
  return open.missing === null ? stepsPage(name, open, words, noticeHtml) : poorPage(name, open, words, noticeHtml);
}

function poorPage(name: string, open: Open, words: Words, noticeHtml: string): ProtectPage {
  return {
    title: words.title,
    lead: `${words.why} This costs ${xian(open.cost)}, and the account has too little.`,
    bodyHtml: `
      ${renderAccount(name, open, renderSummaryRow("Balance", xian(open.balance)) + renderSummaryRow("Cost", xian(open.cost)) + renderSummaryRow("Missing", xian(open.missing!), { tone: "warning" }))}
      <section class="s-card stack">
        <h2>Get ${escapeHtml(xian(open.missing!))}</h2>
        <p>Ask somebody to send at least this much to your address. This page goes on as soon as it arrives.</p>
        <p class="mono" id="address">${escapeHtml(open.publicKey)}</p>
        ${button("copy", "Copy address")}
      </section>
      ${noticeHtml}`
  };
}

/** The three steps. Those behind the holder are closed, those ahead can't be used yet. */
function stepsPage(name: string, open: Open, words: Words, noticeHtml: string): ProtectPage {
  const saved = open.keys === "saved";
  return {
    title: words.title,
    lead: words.lead,
    bodyHtml: `
      ${renderAccount(name, open, renderSummaryRow("Balance", xian(open.balance)))}
      ${noticeHtml}
      <ol class="steps">
        ${renderStep(1, "Save your backup", saved, `
          <p>The file holds your new keys. Afterwards it is <strong>the only way back</strong> to this account: ${words.afterwards}, and nobody can reset the password.</p>
          <form id="${words.save}" class="stack">
            <label>Password for the file
              <input id="new-password" type="password" autocomplete="new-password" required minlength="${MIN_WALLET_PASSWORD_LENGTH}" placeholder="At least ${MIN_WALLET_PASSWORD_LENGTH} characters" />
            </label>
            <label>Repeat it
              <input id="new-password-again" type="password" autocomplete="new-password" required />
            </label>
            <button type="submit" class="button">${open.keys === "none" ? "Save backup file" : "Save the file again"}</button>
          </form>
          <p class="hint">Copy the file to a second place, for example a USB stick, and write the password down somewhere else.</p>`)}
        ${renderStep(2, "Check that it opens", saved, `
          <p>Choose the file you just saved. The wallet opens it with your password, so you know that both are right.</p>
          <form id="${words.check}" class="stack">
            ${renderFileFields("The saved file")}
            <button type="submit" class="button" ${open.keys === "none" ? "disabled" : ""}>Check the file</button>
          </form>`)}
        ${renderStep(3, words.title, false, `
          <ul class="facts">
            <li>It costs <strong>${escapeHtml(xian(open.cost))}</strong>. ${escapeHtml(xian(open.left!))} stay in your account.</li>
            ${words.facts.map((fact) => `<li>${fact}</li>`).join("")}
          </ul>
          <button type="button" class="button sign" data-do="${words.action}" ${saved ? "" : "disabled"}>${words.button} for ${escapeHtml(xian(open.cost))}</button>`)}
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
