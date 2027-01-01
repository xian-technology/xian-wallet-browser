import { budgetXian, formatXianFee } from "@xian-tech/wallet-core";
import { typeCommasAsPoints } from "@xian-tech/client";
import {
  describePrivatePayment,
  formatPrivateXianAmount,
  parsePrivateXianAmount,
  PRIVATE_PAYMENT_CHI,
  PRIVATE_XIAN_INVOICE_FILE_MAX_BYTES,
  PRIVATE_XIAN_ONE_PIECE,
  readPrivateXianInvoice,
  privateXianInvoiceFingerprint,
  privatePaymentMessage,
  type PrivatePaymentIntent,
  type PrivatePaymentOperation,
  type PrivatePaymentReview,
  type PrivateWalletCommand,
  type PrivateWalletResult,
} from "@xian-tech/client/matrict-product";
import {
  STORAGE_KEY,
  walletStoragePrivateContextChanged,
} from "../shared/storage";
import { sendRuntimeMessage } from "../shared/messages";

typeCommasAsPoints(document);

const pages = {
  manage: [
    "Manage private XIAN",
    "See your private balance, save a backup, or move XIAN in and out.",
  ],
  send: [
    "Send privately",
    "Pay an invoice with private XIAN. Everyone can see that your account paid a fee, but not the amount or the receiver.",
  ],
  receive: [
    "Receive privately",
    "Create an invoice for one payment and give it only to the payer.",
  ],
  deposit: [
    "Add XIAN",
    "Move public XIAN into your private balance. Your account and the amount are public.",
  ],
  withdraw: [
    "Withdraw XIAN",
    "Move private XIAN to a public address. The address and the amount are public.",
  ],
} as const;
type Page = keyof typeof pages;
function page(): Page {
  const name = location.hash.slice(1);
  return Object.hasOwn(pages, name) ? (name as Page) : "manage";
}
function el<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
const field = (id: string) => el<HTMLInputElement>(id);
const text = (id: string) => field(id).value.trim();
const hide = (id: string, hidden: boolean) => {
  el(id).hidden = hidden;
};
function hint(value: string) {
  el("status").textContent = value;
}
let profile: PrivateWalletResult = {};
let revision = 0;
let busy = false;
let preparing = false;
let review: PrivatePaymentReview | undefined;
let submitted: PrivatePaymentReview | undefined;
let onePiece = false;
let confirmedAllowance: string | undefined;
async function run(input: PrivateWalletCommand) {
  const start = revision;
  const result = await sendRuntimeMessage<PrivateWalletResult>({
    type: "wallet_private_payments",
    input,
  });
  if (start !== revision)
    throw Error("Wallet view changed. Reopen this action.");
  return result;
}
function op(): PrivatePaymentOperation {
  if (page() === "send") return "transfer";
  if (page() === "withdraw") return "withdraw";
  if (page() === "deposit") return confirmedAllowance ? "deposit" : "allowance";
  throw Error("Select a private payment action.");
}
function draw() {
  const screen = page();
  const [title, description] = pages[screen];
  el("title").textContent = title;
  document.title = title + " · Xian Wallet";
  el("description").textContent = description;
  const configured = !!profile.configured;
  const exists = !!profile.exists;
  const pending = !!profile.pendingHash;
  const paying =
    screen === "send" || screen === "deposit" || screen === "withdraw";
  const spending = exists && paying && !pending;
  hide("manage-link", screen === "manage");
  hide("setup", configured);
  hide("wallet", !configured || !!review);
  hide("onboard", exists);
  hide("enroll", exists);
  hide("available", !exists);
  hide("actions", screen !== "manage");
  hide("manage", !exists || screen !== "manage");
  hide("receive", !exists || screen !== "receive");
  hide("payment", !paying || pending);
  hide("password-label", exists && paying && (pending || op() === "allowance"));
  hide("fee", !spending);
  hide("prepare", !spending);
  hide("revoke", !spending || !confirmedAllowance);
  hide("one-piece", !exists || !onePiece || pending);
  hide("pending", !pending);
  el("pending-hash").textContent = profile.pendingHash ?? "";
  el<HTMLFieldSetElement>("wallet").disabled = !configured || busy;
  el("node").textContent = profile.node ?? "";
  for (const id of ["turn-on", "configure", "offline-restore", "approve", "cancel"])
    el<HTMLButtonElement>(id).disabled = busy;
  hide("review", !review);
  hide("abort-prepare", !preparing);
  if (!paying) return;
  const action = op();
  const box = el<HTMLDetailsElement>("destination");
  box.hidden = action === "allowance";
  box.toggleAttribute("data-always", action !== "deposit");
  if (action !== "deposit") box.open = true;
  hide("invoice-file-label", action === "withdraw");
  el("destination-title").textContent =
    action === "withdraw" ? "Public XIAN address" : "One-time invoice of the receiver";
  field("recipient").placeholder = action === "withdraw" ? "Leave empty for your own account" : "";
  hide("step", screen !== "deposit");
  el("step").textContent = confirmedAllowance
    ? "Step 2 of 2: Enter your password to add the XIAN."
    : "This takes two steps: First you allow the private pool to take the amount, then you add it.";
  const usual = action === "allowance" ? null : PRIVATE_PAYMENT_CHI[action];
  field("chi").placeholder = usual === null ? "Estimated by your node" : String(usual);
  el("fee-help").textContent =
    usual === null
      ? "Leave it empty to let your node estimate the fee. The node then sees this permission before you confirm it."
      : `Leave it empty to use ${usual.toLocaleString("en-US")} chi, which is enough on a network with the usual costs. The payment stays on this device until you confirm it.`;
  el("prepare").textContent =
    screen === "deposit" ? "Continue" : "Review payment";
}
function clearBalance() {
  onePiece = false;
  hide("balance", true);
  el("balance-amount").textContent = "";
  el("balance-note").textContent = "";
}
function clearReview() {
  review = undefined;
  el("review-text").replaceChildren();
  el("review-checkpoint").replaceChildren();
  el<HTMLDetailsElement>("review-network").open = false;
  el("review-amount").textContent = "";
  el("review-note").textContent = "";
  hide("review", true);
}
function clearDraft() {
  clearReview();
  for (const id of [
    "password",
    "offline-password",
    "recipient",
    "invoice-file",
    "amount",
    "chi",
    "pin",
    "invoice-result",
    "invoice-fingerprint",
    "offline-file",
    "restore-file",
  ])
    field(id).value = "";
  hide("invoice-box", true);
  el<HTMLDetailsElement>("destination").open = false;
  hide("receipt", true);
  clearBalance();
  confirmedAllowance = undefined;
  submitted = undefined;
}
async function status() {
  profile = await run({ action: "status" });
  draw();
}
function bind(id: string, fn: () => Promise<void>, progress?: string) {
  el(id).addEventListener("click", async () => {
    if (busy) return;
    const start = revision;
    busy = true;
    preparing = ["prepare", "revoke", "add-piece"].includes(id);
    draw();
    if (progress) hint(progress);
    try {
      await fn();
    } catch (error) {
      if (start !== revision) return;
      clearReview();
      await status().catch(() => {
        profile = {};
      });
      if (start === revision) {
        const message = (id === "approve" || id === "resume") && profile.pendingHash
          ? privatePaymentMessage("unknown")
          : error instanceof Error ? error.message : String(error);
        if (message === PRIVATE_XIAN_ONE_PIECE) onePiece = true;
        hint(message);
      }
    } finally {
      if (start === revision) {
        busy = false;
        preparing = false;
        draw();
        window.scrollTo(0, 0);
      }
    }
  });
}
function password(id = "password") {
  const value = field(id).value;
  if (!value) {
    field(id).focus({ preventScroll: true });
    throw Error("Enter the password of your private wallet.");
  }
  field(id).value = "";
  return value;
}
function download(data: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
bind("offline-restore", async () => {
  const file = field("offline-file").files?.[0];
  if (!file) throw Error("Choose an encrypted backup.");
  await run({
    action: "restoreOffline",
    file: await file.text(),
    profile: text("pin"),
    password: password("offline-password"),
  });
  await status();
  hint(
    "Private wallet restored. Show your balance once the node is online again.",
  );
});
async function turnOn(file?: string) {
  await run({ action: "configure", ...(file === undefined ? {} : { file }) });
  await status();
  hint(
    profile.exists
      ? "Private XIAN is on."
      : "Private XIAN is on. Now create your private wallet.",
  );
}
bind("turn-on", () => turnOn(), "Checking the node…");
bind("configure", () => turnOn(text("pin")), "Checking the node…");
bind("create", async () => {
  await run({ action: "create", password: password() });
  await status();
  hint(
    "Private wallet created. Save its backup under Manage private XIAN.",
  );
});
bind("restore", async () => {
  const file = field("restore-file").files?.[0];
  if (!file) throw Error("Choose an encrypted backup.");
  await run({
    action: "restore",
    file: await file.text(),
    password: password(),
  });
  await status();
  hint(
    "Private wallet restored. Show your balance to find received XIAN.",
  );
});
bind(
  "invoice",
  async () => {
    const result = await run({ action: "invoice", password: password() });
    field("invoice-result").value = readPrivateXianInvoice(
      result.invoice ?? "",
    );
    field("invoice-fingerprint").value = privateXianInvoiceFingerprint(
      field("invoice-result").value,
    );
    hide("invoice-box", false);
    hint("Invoice ready. Give it to one payer.");
  },
  "Creating your invoice…",
);
bind("save-invoice", async () => {
  download(
    readPrivateXianInvoice(field("invoice-result").value) + "\n",
    "xian-private-invoice.xmi",
    "text/plain",
  );
  hint("Invoice file saved. Give it only to the payer.");
});
bind("copy-invoice", async () => {
  await navigator.clipboard.writeText(
    readPrivateXianInvoice(field("invoice-result").value),
  );
  hint("Invoice copied. Give it only to the payer.");
});
el("invoice-file").addEventListener("change", async () => {
  const file = field("invoice-file").files?.[0];
  if (!file) return;
  const start = revision;
  clearReview();
  field("recipient").value = "";
  try {
    if (file.size > PRIVATE_XIAN_INVOICE_FILE_MAX_BYTES)
      throw Error("Invoice file is too large.");
    const invoice = readPrivateXianInvoice(await file.text());
    if (revision !== start || field("invoice-file").files?.[0] !== file) return;
    field("recipient").value = invoice;
    hint("Invoice loaded. Check the recipient and amount before confirming.");
  } catch (error) {
    if (start === revision)
      hint(error instanceof Error ? error.message : String(error));
  }
});
bind(
  "sync",
  async () => {
    const result = await run({ action: "balance", password: password() });
    const [balance, spendable] = [result.balance, result.spendable].map(String);
    onePiece = balance !== "0" && spendable === "0";
    el("balance-amount").textContent =
      `${formatPrivateXianAmount(balance!)} XIAN`;
    el("balance-note").textContent =
      onePiece || balance === spendable
        ? `Checked at block ${result.height}.`
        : `One payment can move up to ${formatPrivateXianAmount(spendable!)} XIAN. Checked at block ${result.height}.`;
    hide("balance", false);
    hint("");
  },
  "Looking for your payments…",
);
bind("export", async () => {
  const { backup } = await run({ action: "export" });
  if (!backup) throw Error("No encrypted backup.");
  download(backup, "xian-private-wallet.json", "application/json");
  hint("Backup saved.");
});
el("amount").addEventListener("input", () => {
  confirmedAllowance = undefined;
  clearReview();
  draw();
});
el("recipient").addEventListener("input", () => {
  field("invoice-file").value = "";
});
function feeLimit(action: PrivatePaymentOperation): PrivatePaymentIntent["chi"] {
  const chi = text("chi");
  if (!chi) return action === "allowance" ? "estimate" : PRIVATE_PAYMENT_CHI[action];
  if (!/^[1-9][0-9]*$/.test(chi) || !Number.isSafeInteger(Number(chi)))
    throw Error("Enter the highest fee as a whole number of chi, or leave it empty.");
  return Number(chi);
}
function destination(action: PrivatePaymentOperation): string {
  const entered = field("recipient").value;
  if (action === "allowance" || (action === "deposit" && !entered)) return "";
  return action === "withdraw" ? entered.trim() : readPrivateXianInvoice(entered);
}
function fact(list: HTMLElement, label: string, value: string | Node) {
  const term = document.createElement("dt"),
    entry = document.createElement("dd");
  term.textContent = label;
  entry.append(value);
  list.append(term, entry);
}
function feeText({ chi, chiRate }: PrivatePaymentReview): string {
  const amount = `${chi.toLocaleString("en-US")} chi`;
  if (!chiRate) return amount;
  // Private reviews have already passed the validating node's paid-only fee cap.
  const xian = budgetXian(chi, { txFeeMode: "paid_metered", maxTxChi: chi, chiRate: String(chiRate) });
  return `${formatXianFee(xian)} (${amount})`;
}
function fullInvoice(invoice: string) {
  const details = document.createElement("details"),
    summary = document.createElement("summary"),
    code = document.createElement("code");
  summary.textContent = "Show full one-time invoice";
  code.textContent = invoice;
  details.append(summary, code);
  return details;
}
function showReview(next: PrivatePaymentReview) {
  review = next;
  const { title, note } = describePrivatePayment(next);
  el("review-title").textContent = title;
  el("review-note").textContent = note;
  el("review-amount").textContent =
    formatPrivateXianAmount(next.amount) + " XIAN";
  const detail = el("review-text"),
    checkpoint = el("review-checkpoint");
  detail.replaceChildren();
  checkpoint.replaceChildren();
  if (next.op === "allowance") fact(detail, "Who may take it", "The private pool");
  else if (next.recipient.startsWith("xmi1:")) {
    fact(detail, "To", fullInvoice(next.recipient));
    fact(detail, "Invoice fingerprint", privateXianInvoiceFingerprint(next.recipient));
  } else fact(detail, "To", next.recipient || "Your private wallet");
  fact(detail, "Highest fee", feeText(next));
  fact(detail, "Account that pays the fee", next.sender);
  fact(checkpoint, "Network", next.scope.chain_id);
  fact(checkpoint, "Pool", next.scope.pool_id);
  fact(checkpoint, "Checked at block", next.height);
  hint("");
  requestAnimationFrame(() => {
    if (review) el("review-title").focus({ preventScroll: true });
  });
}
async function prepareReview(intent: PrivatePaymentIntent, secret: string) {
  const result = await run({ action: "prepare", password: secret, intent });
  if (!result.review) throw Error("No prepared payment.");
  showReview(result.review);
}
bind(
  "prepare",
  async () => {
    const amount = parsePrivateXianAmount(text("amount"));
    if (op() === "allowance") {
      const { allowance } = await run({ action: "allowance" });
      if (allowance === amount) {
        confirmedAllowance = amount;
        hint("");
        return;
      }
    }
    const action = op();
    const intent = {
      op: action,
      recipient: destination(action),
      amount,
      chi: feeLimit(action),
    };
    await prepareReview(intent, action === "allowance" ? "" : password());
  },
  "Preparing the transaction on this device…",
);
bind(
  "revoke",
  () =>
    prepareReview(
      { op: "allowance", recipient: "", amount: "0", chi: "estimate" },
      "",
    ),
  "Preparing the transaction on this device…",
);
bind(
  "add-piece",
  () =>
    prepareReview(
      { op: "deposit", recipient: "", amount: "0", chi: PRIVATE_PAYMENT_CHI.deposit },
      password(),
    ),
  "Preparing the transaction on this device…",
);
/** `submitted` is unknown for a transaction from an earlier visit. */
function receiptText(receipt: NonNullable<PrivateWalletResult["receipt"]>) {
  if (receipt.failed)
    return "The transaction failed. No XIAN moved, but the network kept its fee.";
  if (!receipt.finalized)
    return privatePaymentMessage("unknown");
  return submitted ? describePrivatePayment(submitted).done : "The transaction is confirmed.";
}
function takeReceipt(receipt: NonNullable<PrivateWalletResult["receipt"]>) {
  const { op: done, amount } = submitted ?? {};
  submitted = undefined;
  if (receipt.failed) return;
  confirmedAllowance = done === "allowance" && amount !== "0" ? amount : undefined;
  field("chi").value = "";
  // After an empty deposit the payment it was made for can go on.
  if (done === "allowance" || amount === "0") return;
  for (const id of ["recipient", "invoice-file", "amount"]) field(id).value = "";
}
async function showReceipt(receipt: PrivateWalletResult["receipt"]) {
  if (!receipt) throw Error("Missing transaction receipt.");
  await status();
  clearBalance();
  const message = receiptText(receipt);
  if (receipt.finalized) takeReceipt(receipt);
  hint(message);
  el("receipt").textContent = `Transaction ${receipt.hash}`;
  hide("receipt", false);
}
bind(
  "resume",
  async () => showReceipt((await run({ action: "resume" })).receipt),
  "Checking the saved transaction…",
);
bind(
  "approve",
  async () => {
    if (!review) throw Error("Review the payment first.");
    submitted = review;
    const id = review.id;
    clearReview();
    await showReceipt((await run({ action: "approve", id })).receipt);
  },
  "Sending the transaction and waiting for its confirmation…",
);
bind("cancel", async () => {
  clearReview();
  await run({ action: "cancel" });
  hint("Cancelled. Nothing was sent.");
});
el("abort-prepare").addEventListener("click", async () => {
  if (!preparing) return;
  const start = ++revision;
  preparing = false;
  clearReview();
  draw();
  hint("Cancelled. Nothing was signed or sent.");
  try {
    await run({ action: "cancel" });
  } catch {
    // The local review ID was discarded even if the worker has already stopped.
  } finally {
    if (revision === start) {
      busy = false;
      draw();
    }
  }
});
function reset() {
  if (preparing) void run({ action: "cancel" }).catch(() => {});
  preparing = false;
  revision++;
  busy = false;
  clearDraft();
  profile = {};
  draw();
}
async function openView() {
  const start = revision;
  hint("Checking wallet…");
  try {
    await status();
    if (revision === start)
      hint(profile.configured ? "" : "Private XIAN is not turned on yet.");
  } catch (error) {
    if (revision === start)
      hint(error instanceof Error ? error.message : String(error));
  }
}
window.addEventListener("hashchange", () => {
  reset();
  void openView();
});
chrome.storage.onChanged.addListener(
  (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (
      area === "local" &&
      walletStoragePrivateContextChanged(changes[STORAGE_KEY])
    ) {
      reset();
      hide("setup", true);
      hint(
        "Wallet account or network changed. Reopen this action from the wallet.",
      );
      return;
    }
    if (
      area === "session" &&
      changes.xianWalletShellSession &&
      !changes.xianWalletShellSession.newValue
    ) {
      reset();
      hide("setup", true);
      hint("Wallet locked. Unlock the wallet and reopen this action.");
    }
  },
);
window.addEventListener("pagehide", reset);
draw();
void openView();
