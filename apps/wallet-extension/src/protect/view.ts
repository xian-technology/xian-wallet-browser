import { KEY_CHANGE_TEXT, upgradeNotice, type NewKeysOpen } from "@xian-tech/client";
import { MIN_WALLET_PASSWORD_LENGTH, truncateAddress, type WalletKeyChange, type WalletUpgrade } from "@xian-tech/wallet-core";

import { escapeAttribute, escapeHtml } from "../shared/format";
import { renderSeal } from "../shared/brand";
import { renderCard, renderSummaryRow } from "../shared/ui";

/**
 * What the page shows: new keys for an old account, other keys for one that somebody may have seen,
 * or an account that comes from a file. `name` is that of the account in the wallet.
 */
export type ProtectModel =
  | { view: "loading" | "empty" | "locked" }
  | { view: "problem"; message: string }
  | { view: "account"; name: string; upgrade: WalletUpgrade }
  /** `start`: the holder asked for the steps, where the page doesn't show them by itself. `done`: the page saw them succeed. */
  | { view: "keys"; name: string; change: WalletKeyChange; start?: boolean; done?: boolean }
  /** `several`: the file has more than one account, so its address is needed too. */
  | { view: "file"; several: boolean }
  | { view: "added"; name: string; publicKey: string };

export interface ProtectPage {
  title: string;
  lead: string;
  bodyHtml: string;
}

const PROTECT = "Protect your account";
export const CHANGE = "Change the keys";
export const OPEN_FILE = "Open an account from a file";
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
      return keysPage(model.name, model.change, model.start, model.done);
    case "file":
      return {
        title: OPEN_FILE,
        lead: "The account joins the others in this wallet. You can choose the backup file of one account, or the one you saved when you protected it.",
        bodyHtml: `
      <form id="add" class="stack">
        ${renderFileFields("The backup file")}
        ${model.several ? `<label>Address of the account you mean
              <input id="address" class="mono" autocomplete="off" spellcheck="false" required />
            </label>` : ""}
        <button type="submit" class="button">Open the account</button>
      </form>`
      };
    case "added":
      return {
        title: "Your account is here",
        lead: "You can use it in the wallet now, and close this page.",
        bodyHtml: `${renderAccount(model.name, model)}<p class="banner">Keep the file and its password. The recovery phrase of this wallet doesn't bring this account back.</p>`
      };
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
    case "replaced":
      return replacedPage(name, upgrade, upgrade.state, renderOthers(upgrade));
    default:
      return { title: notice!.title, lead: notice!.text, bodyHtml: renderAccount(name, upgrade) + renderOthers(upgrade) };
  }
}

function keysPage(name: string, change: WalletKeyChange, start = false, done = false): ProtectPage {
  switch (change.state) {
    case "sent":
      return sentPage(name, change);
    case "open":
      return openPage(name, change, CHANGE_WORDS, `<p class="banner banner-warning">${KEY_CHANGE_TEXT.others}</p>${renderGuide()}`);
    case "replaced":
      return replacedPage(name, change, change.state);
    case "changed":
    case "from_file": {
      const { again } = change;
      if (start || again.keys !== "none") return openPage(name, { ...change, ...again }, AGAIN_WORDS, "");
      if (done) return {
        title: "Your account has its new keys",
        lead: "Your wallet uses them from now on. You can close this page.",
        bodyHtml: `${renderAccount(name, change)}<p class="banner">Keep the new backup file and its password. ${change.state === "changed" ? "Your recovery phrase alone and older files don't" : "The files from before don't"} open this account anymore.</p>`
      };
      return change.state === "changed"
        ? { title: "This account has other keys", lead: KEY_CHANGE_TEXT.changed, bodyHtml: `${renderAccount(name, change)}<p class="banner">${KEY_CHANGE_TEXT.others}</p>${button("start", "Change them again")}` }
        : { title: CHANGE, lead: KEY_CHANGE_TEXT.fromFile, bodyHtml: `${renderAccount(name, change)}<p>You need the backup file you have now, and you get a new one.</p>${button("start", "Start")}` };
    }
    case "unused":
      return { title: CHANGE, lead: KEY_CHANGE_TEXT.unused, bodyHtml: renderAccount(name, change) + renderGuide() };
    case "not_from_phrase":
      return { title: CHANGE, lead: KEY_CHANGE_TEXT.notFromPhrase, bodyHtml: renderAccount(name, change) };
  }
}

type Account = { publicKey: string };
type Open = Account & NewKeysOpen;

function sentPage(name: string, account: Account): ProtectPage {
  const { title, text } = upgradeNotice({ state: "sent" })!;
  return { title, lead: `${text} You can close this page and look again later: nothing gets lost.`, bodyHtml: renderAccount(name, account) + `<div class="working">${renderSeal("seal-lg is-working")}</div>` };
}

/** The account is here, its current keys are in a file: opened here, it works again in its place. */
function replacedPage(name: string, account: Account, state: "replaced" | "elsewhere", noticeHtml = ""): ProtectPage {
  const { title, text } = upgradeNotice({ state })!;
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

function renderFileFields(label: string, id = "file"): string {
  return `
            <label class="file-field">${label}
              <input id="${id}" type="file" accept=".json,application/json" required />
            </label>
            <label>Its password
              <input id="${id}-password" type="password" autocomplete="off" required />
            </label>`;
}

function renderGuide(): string {
  return `<p><a href="${NEW_WALLET_GUIDE}" target="_blank" rel="noopener">How to move everything to a new wallet</a></p>`;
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
  /** The keys that allow the change are in a file, which the last step asks for. */
  needsFile?: true;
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
/** The phrase can't do it, or not anymore: the file from before does. */
const AGAIN_WORDS: Words = {
  ...CHANGE_WORDS,
  why: KEY_CHANGE_TEXT.fromFile,
  lead: KEY_CHANGE_TEXT.fromFile,
  afterwards: "the backup file from before no longer opens it",
  facts: [
    "<strong>It can't be undone.</strong> Afterwards the backup file from before can do nothing with this account.",
    "Whoever has that file and its password could do this before you, and the account would be theirs. So don't wait."
  ],
  action: "sendWithFile",
  needsFile: true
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
          ${words.needsFile
            ? `<form id="${words.action}" class="stack">
            ${renderFileFields("The backup file from before", "old-file")}
            <button type="submit" class="button sign" ${saved ? "" : "disabled"}>${words.button} for ${escapeHtml(xian(open.cost))}</button>
          </form>`
            : `<button type="button" class="button sign" data-do="${words.action}" ${saved ? "" : "disabled"}>${words.button} for ${escapeHtml(xian(open.cost))}</button>`}`)}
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
