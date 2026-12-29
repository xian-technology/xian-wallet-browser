import type { WalletBackup, WalletKeyChange, WalletUpgrade } from "@xian-tech/wallet-core";

import { downloadJsonText, parseWalletBackupJson, isAccountFile } from "../shared/backup-file";
import { keepForm } from "../shared/keep-form";
import { ACCOUNT_FILE_WAITS_KEY, sendRuntimeMessage, type PopupRuntimeState } from "../shared/messages";
import { STORAGE_KEY, walletStorageSigningContextChanged } from "../shared/storage";
import { CHANGE, OPEN_FILE, protectPage, type ProtectModel } from "./view";

/** How often the page looks again while the network or somebody else has to do something. */
const WAIT_MS = 2_000;
/** Settings, Change keys: other keys for an account. Otherwise new keys for an old account. */
const changesKeys = () => location.hash === "#keys";
/** Accounts, Open an account from a file. */
const opensFile = () => location.hash === "#file";
/** Whether the holder wants to change keys that were changed before. */
let start = false;
/** Whether this page sent a change of keys, or saw it on its way: then it says when it came through. */
let sent = false;

const main = document.querySelector<HTMLElement>("#page")!;
const message = document.querySelector<HTMLElement>("#message")!;
let model: ProtectModel = { view: "loading" };
let shown = "";
let timer: ReturnType<typeof setTimeout> | undefined;
let busy = false;

function draw(next: ProtectModel): void {
  model = next;
  const page = protectPage(model, changesKeys() ? CHANGE : opensFile() ? OPEN_FILE : undefined);
  const html = `<h1>${page.title}</h1><p id="description" class="lead">${page.lead}</p>${page.bodyHtml}`;
  document.title = `${page.title} · Xian Wallet`;
  if (html !== shown) {
    const restore = keepForm(main);
    const files = [...main.querySelectorAll<HTMLInputElement>("input[type=file]")].filter(({ files }) => files?.length);
    shown = html;
    main.innerHTML = html;
    restore();
    // A chosen file is lost with its field, so the field itself moves on.
    for (const file of files) main.querySelector(`#${file.id}`)?.replaceWith(file);
  }
  clearTimeout(timer);
  if (waits(model)) timer = setTimeout(() => void load(), WAIT_MS);
}

function waits(current: ProtectModel): boolean {
  const now = current.view === "account" ? current.upgrade
    : current.view !== "keys" ? null
    : "again" in current.change ? current.change.again : current.change;
  return now?.state === "sent" || (now?.state === "open" && now.missing !== null);
}

function tell(text: string, tone: "" | "danger" | "success" = ""): void {
  message.className = `banner${tone ? ` banner-${tone}` : ""}`;
  message.textContent = text;
  if (text) message.scrollIntoView({ block: "nearest" });
}

/** The page for what the wallet says about the active account. */
async function look(): Promise<ProtectModel & { view: "account" | "keys" }> {
  const now = changesKeys()
    ? { view: "keys" as const, change: await sendRuntimeMessage<WalletKeyChange>({ type: "wallet_get_key_change" }) }
    : { view: "account" as const, upgrade: await sendRuntimeMessage<WalletUpgrade>({ type: "wallet_get_upgrade" }) };
  const { publicKey } = now.view === "keys" ? now.change : now.upgrade;
  if (now.view === "keys" && now.change.state === "sent") sent = true;
  // The search for old accounts may have chosen another one.
  const { accounts } = await sendRuntimeMessage<PopupRuntimeState>({ type: "wallet_get_popup_state" });
  return { ...now, name: accounts.find((account) => account.publicKey === publicKey)?.name ?? "Account", ...(now.view === "keys" ? { start, done: sent } : {}) };
}

async function load(): Promise<void> {
  try {
    const state = await sendRuntimeMessage<PopupRuntimeState>({ type: "wallet_get_popup_state" });
    if (!state.hasWallet) return draw({ view: "empty" });
    if (!state.unlocked) return draw({ view: "locked" });
    if (opensFile()) return draw(model.view === "file" || model.view === "added" ? model : { view: "file", several: false });
    const next = await look();
    draw(next);
    const { error } = next.view === "keys" ? next.change : next.upgrade;
    if (error) tell(error, "danger");
  } catch (error) {
    // While the page waits, one unanswered question is no news.
    if (waits(model)) return draw(model);
    draw({ view: "problem", message: error instanceof Error ? error.message : String(error) });
  }
}

const field = (id: string) => main.querySelector<HTMLInputElement>(`#${id}`)!;

const FILE_CHECKED = "The file opens and has your new keys.";

async function chosenFile(id = "file"): Promise<{ file: string; password: string }> {
  return { file: await field(id).files![0]!.text(), password: field(`${id}-password`).value.trim() };
}

async function save(make: (password: string) => Promise<string>): Promise<string> {
  const password = field("new-password").value.trim();
  if (password !== field("new-password-again").value.trim()) throw new Error("The two passwords are not the same.");
  downloadJsonText(await make(password), `xian-wallet-new-keys-${new Date().toISOString().slice(0, 10)}.json`);
  // The next step is about knowing it, not about copying it from above.
  field("new-password").value = field("new-password-again").value = "";
  return "The file is in your downloads. Now check that it opens.";
}

/** What each button and form does. The text is said when it worked. */
const actions: Record<string, () => Promise<string>> = {
  async again() {
    return "";
  },
  async unlock() {
    await sendRuntimeMessage({ type: "wallet_unlock", password: field("unlock-password").value.trim() })
      .catch(() => { throw new Error("That password is not right."); });
    return "";
  },
  async copy() {
    await navigator.clipboard.writeText(field("address").textContent!);
    return "Address copied.";
  },
  save: () => save((password) => sendRuntimeMessage<WalletBackup>({ type: "wallet_save_upgrade_backup", password }).then((backup) => JSON.stringify(backup, null, 2))),
  saveKeys: () => save((password) => sendRuntimeMessage<string>({ type: "wallet_save_key_change_backup", password })),
  async check() {
    const { file, password } = await chosenFile();
    await sendRuntimeMessage({ type: "wallet_confirm_upgrade_backup", backup: parseWalletBackupJson(file), password });
    return FILE_CHECKED;
  },
  async checkKeys() {
    await sendRuntimeMessage({ type: "wallet_confirm_key_change", ...await chosenFile() });
    return FILE_CHECKED;
  },
  async open() {
    await sendRuntimeMessage({ type: "wallet_open_changed_keys", ...await chosenFile() });
    return "The file has the keys of this account. You can use it here again.";
  },
  async add() {
    const chosen = await chosenFile();
    try {
      const { publicKey } = await sendRuntimeMessage<{ publicKey: string }>({
        type: "wallet_open_account_file", ...chosen, address: main.querySelector<HTMLInputElement>("#address")?.value.trim()
      });
      localStorage.removeItem(ACCOUNT_FILE_WAITS_KEY);
      const { accounts } = await sendRuntimeMessage<PopupRuntimeState>({ type: "wallet_get_popup_state" });
      model = { view: "added", publicKey, name: accounts.find((account) => account.publicKey === publicKey)?.name ?? "Account" };
      return "";
    } catch (error) {
      if (error instanceof Error && error.message.includes("several accounts")) model = { view: "file", several: true };
      if (error instanceof Error && error.message.includes("no keys for this network") && !isAccountFile(chosen.file))
        throw new Error("This is the backup of a whole wallet, and none of its accounts here needs a file. Import it under Settings, Encrypted backup.");
      throw error;
    }
  },
  async start() {
    start = true;
    sent = false;
    return "";
  },
  async sendWithFile() {
    if (model.view !== "keys" || !("again" in model.change)) return "";
    await sendRuntimeMessage({ type: "wallet_send_key_change", cost: model.change.again.cost, old: await chosenFile("old-file") });
    sent = true;
    start = false;
    return "";
  },
  async send() {
    if (model.view !== "account" || model.upgrade.state !== "open") return "";
    await sendRuntimeMessage({ type: "wallet_send_upgrade", cost: model.upgrade.cost });
    return "";
  },
  async sendKeys() {
    if (model.view !== "keys" || model.change.state !== "open") return "";
    await sendRuntimeMessage({ type: "wallet_send_key_change", cost: model.change.cost });
    sent = true;
    return "";
  }
};

async function run(name: string): Promise<void> {
  if (busy) return;
  busy = true;
  main.inert = true;
  tell("One moment…");
  try {
    const said = await actions[name]!();
    await load();
    tell(said, said ? "success" : "");
  } catch (error) {
    await load();
    tell(error instanceof Error ? error.message : String(error), "danger");
  } finally {
    busy = false;
    main.inert = false;
  }
}

main.addEventListener("submit", (event) => {
  event.preventDefault();
  void run((event.target as HTMLFormElement).id);
});
main.addEventListener("click", (event) => {
  const action = (event.target as HTMLElement).closest<HTMLElement>("[data-do]")?.dataset.do;
  if (action) void run(action);
});
chrome.storage.onChanged.addListener((changes: Record<string, unknown>, area: string) => {
  if (area === "local" && STORAGE_KEY in changes && walletStorageSigningContextChanged(changes[STORAGE_KEY]) && !busy) void load();
});

window.addEventListener("hashchange", () => { start = sent = false; void load(); });

draw(model);
void load();
