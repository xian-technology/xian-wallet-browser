import {
  parsePrivateXianAmount,
  type PrivatePaymentOperation,
  type PrivateWalletCommand,
  type PrivateWalletResult,
} from "@xian-tech/client/matrict-product";
import { sendRuntimeMessage } from "../shared/messages";

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
const text = (id: string) => el<HTMLInputElement>(id).value.trim();
let reviewId: string | null = null;
let busy = false;
const run = (input: PrivateWalletCommand) =>
  sendRuntimeMessage<PrivateWalletResult>({
    type: "wallet_private_payments",
    input,
  });
function hint(value: string) {
  el("status").textContent = value;
}
function clearReview() {
  reviewId = null;
  el("review").hidden = true;
  el("review-text").textContent = "";
}
function hideSensitive() {
  clearReview();
  el<HTMLInputElement>("password").value = "";
  el<HTMLInputElement>("offline-password").value = "";
  el<HTMLTextAreaElement>("invoice-result").value = "";
  el("invoice-box").hidden = true;
  el<HTMLFieldSetElement>("wallet").disabled = true;
  el("pending").hidden = true;
  el("pending-hash").textContent = "";
}
async function status() {
  const result = await run({ action: "status" });
  el<HTMLFieldSetElement>("wallet").disabled = !result.configured;
  el("onboard").hidden = !!result.exists;
  el("available").hidden = !result.exists;
  el<HTMLDetailsElement>("setup").open = !result.configured;
  el("pending").hidden = !result.pendingHash;
  el("pending-hash").textContent = result.pendingHash ?? "";
  el<HTMLButtonElement>("prepare").disabled = !!result.pendingHash;
  return result;
}
function bind(id: string, fn: () => Promise<void>) {
  el(id).addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (error) {
      clearReview();
      await status().catch(hideSensitive);
      hint(error instanceof Error ? error.message : String(error));
    } finally {
      busy = false;
    }
  });
}
function password() {
  const field = el<HTMLInputElement>("password"),
    v = field.value;
  field.value = "";
  return v;
}
bind("offline-restore", async () => {
  const file = el<HTMLInputElement>("offline-file").files?.[0],
    pw = el<HTMLInputElement>("offline-password");
  if (!file) throw Error("Choose an encrypted backup.");
  const password = pw.value;
  pw.value = "";
  await run({
    action: "restoreOffline",
    file: await file.text(),
    profile: text("pin"),
    password,
  });
  await status();
  hint(
    "Private backup restored offline. Sync to verify current on-chain funds.",
  );
});
bind("configure", async () => {
  await run({ action: "configure", file: text("pin") });
  await status();
  hint("Validating node enabled.");
});
bind("create", async () => {
  await run({ action: "create", password: password() });
  await status();
  hint("Private wallet created. Save the encrypted backup.");
});
bind("restore", async () => {
  const file = el<HTMLInputElement>("restore-file").files?.[0];
  if (!file) throw Error("Choose an encrypted backup.");
  await run({
    action: "restore",
    file: await file.text(),
    password: password(),
  });
  await status();
  hint("Private wallet restored.");
});
bind("invoice", async () => {
  const result = await run({ action: "invoice", password: password() });
  el<HTMLTextAreaElement>("invoice-result").value = result.invoice ?? "";
  el("invoice-box").hidden = false;
  hint("Invoice saved locally. Share it with one sender.");
});
bind("sync", async () => {
  const result = await run({ action: "balance", password: password() });
  hint(
    `Finalized balance: ${result.balance} atomic XIAN units at height ${result.height}.`,
  );
});
bind("export", async () => {
  const { backup } = await run({ action: "export" });
  if (!backup) throw Error("No encrypted backup.");
  const url = URL.createObjectURL(
    new Blob([backup], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "xian-private-wallet.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  hint("Encrypted backup exported.");
});
const op = () =>
  el<HTMLSelectElement>("operation").value as PrivatePaymentOperation;
el("operation").addEventListener("change", () => {
  clearReview();
  el("destination-label").hidden = op() === "allowance";
  el<HTMLInputElement>("recipient").value = "";
  el("destination-title").textContent =
    op() === "withdraw"
      ? "Public XIAN account"
      : op() === "transfer"
        ? "Recipient’s private invoice"
        : "Private invoice (optional for a deposit to yourself)";
});
for (const id of ["amount", "recipient", "chi"])
  el(id).addEventListener("input", clearReview);
bind("prepare", async () => {
  clearReview();
  const amount = text("amount"),
    chi = text("chi");
  if (!/^[1-9][0-9]*$/.test(chi)) throw Error("Enter a positive maximum chi.");
  const { review } = await run({
    action: "prepare",
    password: password(),
    intent: {
      op: op(),
      recipient: text("recipient"),
      amount: parsePrivateXianAmount(amount, 8, op() === "allowance"),
      chi: Number(chi),
    },
  });
  if (!review) throw Error("No prepared payment.");
  reviewId = review.id;
  el("review-text").textContent = [
    `Action: ${review.op}`,
    `Amount: ${review.amount} atomic XIAN units`,
    `Destination: ${review.recipient || "Your private wallet"}`,
    `Fee payer: ${review.sender}`,
    `Maximum chi: ${review.chi}`,
    `Chain: ${review.scope.chain_id}`,
    `Pool: ${review.scope.pool_id}`,
    `Finalized source height: ${review.height}`,
  ].join("\n");
  el("review").hidden = false;
  hint("Review the destination and maximum fee before confirming.");
});
async function showReceipt(receipt: PrivateWalletResult["receipt"]) {
  if (!receipt) throw Error("Missing transaction receipt.");
  await status();
  hint(
    `${receipt.failed ? "Failed on chain" : receipt.finalized ? "Finalized" : "Submitted; waiting for finality"} · ${receipt.hash}`,
  );
}
bind("resume", async () =>
  showReceipt((await run({ action: "resume" })).receipt),
);
bind("approve", async () => {
  const id = reviewId;
  clearReview();
  if (!id) throw Error("Review payment first.");
  await showReceipt((await run({ action: "approve", id })).receipt);
});
bind("cancel", async () => {
  clearReview();
  await run({ action: "cancel" });
  hint("Payment review cancelled.");
});
chrome.storage.onChanged.addListener(
  (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (
      area === "session" &&
      changes.xianWalletShellSession &&
      !changes.xianWalletShellSession.newValue
    ) {
      hideSensitive();
      hint("Wallet locked.");
    }
  },
);
window.addEventListener("pagehide", hideSensitive);
status()
  .then((value) =>
    hint(
      value.configured ? "Private wallet ready." : "Private XIAN is disabled.",
    ),
  )
  .catch((error) => hint(error.message));
