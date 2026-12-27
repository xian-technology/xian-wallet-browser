import type { WalletBackup, WalletUpgrade } from "@xian-tech/wallet-core";

import { downloadJsonText, parseWalletBackupJson } from "../shared/backup-file";
import { keepForm } from "../shared/keep-form";
import { sendRuntimeMessage, type PopupRuntimeState } from "../shared/messages";
import { STORAGE_KEY, walletStorageSigningContextChanged } from "../shared/storage";
import { protectPage, type ProtectModel } from "./view";

/** How often the page looks again while the network or somebody else has to do something. */
const WAIT_MS = 2_000;

const main = document.querySelector<HTMLElement>("#page")!;
const message = document.querySelector<HTMLElement>("#message")!;
let model: ProtectModel = { view: "loading" };
let shown = "";
let timer: ReturnType<typeof setTimeout> | undefined;
let busy = false;

function draw(next: ProtectModel): void {
  model = next;
  const page = protectPage(model);
  const html = `<h1>${page.title}</h1><p id="description" class="lead">${page.lead}</p>${page.bodyHtml}`;
  document.title = `${page.title} · Xian Wallet`;
  if (html !== shown) {
    const restore = keepForm(main);
    const file = main.querySelector<HTMLInputElement>("#file");
    shown = html;
    main.innerHTML = html;
    restore();
    // A chosen file is lost with its field, so the field itself moves on.
    if (file?.files?.length) main.querySelector("#file")?.replaceWith(file);
  }
  clearTimeout(timer);
  if (waits(model)) timer = setTimeout(() => void load(), WAIT_MS);
}

function waits(current: ProtectModel): boolean {
  if (current.view !== "account") return false;
  const { upgrade } = current;
  return upgrade.state === "sent" || (upgrade.state === "open" && upgrade.missing !== null);
}

function tell(text: string, tone: "" | "danger" | "success" = ""): void {
  message.className = `banner${tone ? ` banner-${tone}` : ""}`;
  message.textContent = text;
  if (text) message.scrollIntoView({ block: "nearest" });
}

function show(upgrade: WalletUpgrade, state: PopupRuntimeState): void {
  const name = state.accounts.find(({ publicKey }) => publicKey === upgrade.publicKey)?.name ?? "Account";
  draw({ view: "account", name, upgrade });
  if (upgrade.error) tell(upgrade.error, "danger");
}

async function load(): Promise<void> {
  try {
    const state = await sendRuntimeMessage<PopupRuntimeState>({ type: "wallet_get_popup_state" });
    if (!state.hasWallet) return draw({ view: "empty" });
    if (!state.unlocked) return draw({ view: "locked" });
    const upgrade = await sendRuntimeMessage<WalletUpgrade>({ type: "wallet_get_upgrade" });
    // The search for old accounts may have chosen another one.
    show(upgrade, await sendRuntimeMessage<PopupRuntimeState>({ type: "wallet_get_popup_state" }));
  } catch (error) {
    // While the page waits, one unanswered question is no news.
    if (waits(model)) return draw(model);
    draw({ view: "problem", message: error instanceof Error ? error.message : String(error) });
  }
}

const field = (id: string) => main.querySelector<HTMLInputElement>(`#${id}`)!;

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
  async save() {
    const password = field("new-password").value.trim();
    if (password !== field("new-password-again").value.trim()) throw new Error("The two passwords are not the same.");
    const backup = await sendRuntimeMessage<WalletBackup>({ type: "wallet_save_upgrade_backup", password });
    downloadJsonText(JSON.stringify(backup, null, 2), `xian-wallet-new-keys-${new Date().toISOString().slice(0, 10)}.json`);
    // The next step is about knowing it, not about copying it from above.
    field("new-password").value = field("new-password-again").value = "";
    return "The file is in your downloads. Now check that it opens.";
  },
  async check() {
    const file = field("file").files![0]!;
    const backup = parseWalletBackupJson(await file.text());
    await sendRuntimeMessage({ type: "wallet_confirm_upgrade_backup", backup, password: field("file-password").value.trim() });
    return "The file opens and has your new keys.";
  },
  async send() {
    if (model.view !== "account" || model.upgrade.state !== "open") return "";
    await sendRuntimeMessage({ type: "wallet_send_upgrade", cost: model.upgrade.cost });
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

draw(model);
void load();
