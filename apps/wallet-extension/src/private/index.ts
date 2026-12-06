import {
  formatPrivateXianAmount,
  parsePrivateXianAmount,
  PRIVATE_XIAN_INVOICE_FILE_MAX_BYTES,
  readPrivateXianInvoice,
  privateXianInvoiceFingerprint,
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

const pages = {
  manage: [
    "Manage private XIAN",
    "Check your finalized balance, save a backup, or move XIAN into or out of this wallet.",
  ],
  send: [
    "Send privately",
    "Pay a one-time invoice with private XIAN. The network can see your fee-paying account.",
  ],
  receive: [
    "Receive privately",
    "Create a one-time XIAN invoice and share it only with the payer.",
  ],
  deposit: [
    "Add XIAN",
    "Move public XIAN into the private pool. The funding account and amount are public.",
  ],
  withdraw: [
    "Withdraw XIAN",
    "Move private XIAN to a public address. The destination, amount and fee-paying account are public.",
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
let confirmedAllowance: string | undefined;
const names: Record<PrivatePaymentOperation, string> = {
  allowance: "Review exact allowance",
  deposit: "Review deposit",
  withdraw: "Review withdrawal",
  transfer: "Review private payment",
};
async function run(
  input: PrivateWalletCommand | { action: "depositAllowance" },
) {
  const start = revision;
  const result = await sendRuntimeMessage<
    PrivateWalletResult & { allowance?: string }
  >({ type: "wallet_private_payments", input });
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
  hide("password-label", exists && paying && pending);
  hide("fee-notice", !exists || !paying || pending);
  hide("prepare", !exists || !paying || pending);
  hide("pending", !pending);
  el("pending-hash").textContent = profile.pendingHash ?? "";
  el<HTMLFieldSetElement>("wallet").disabled = !configured || busy;
  for (const id of ["configure", "offline-restore", "approve", "cancel"])
    el<HTMLButtonElement>(id).disabled = busy;
  hide("review", !review);
  hide("abort-prepare", !preparing);
  if (!paying) return;
  const action = op();
  if (action !== "allowance") field("fee-mode").value = "manual";
  hide("fee-choice", action !== "allowance");
  hide("local-fee-help", action === "allowance");
  const estimate =
    action === "allowance" && field("fee-mode").value === "estimate";
  const example =
    action === "deposit" ? "5600" : action === "allowance" ? "410" : "44000";
  field("chi").placeholder = "e.g. " + example;
  el("local-fee-help").textContent =
    `A 50-pair test network used a budget of ${Number(example).toLocaleString("en-US")} chi for this operation. Your network's cost may differ. The draft stays on this device until you confirm.`;
  hide("estimate-disclosure", !estimate);
  hide("manual-budget", estimate);
  hide("destination-label", action === "allowance");
  hide("invoice-file-label", action !== "transfer" && action !== "deposit");
  hide("check-allowance", screen !== "deposit" || !!confirmedAllowance);
  hide("deposit-progress", screen !== "deposit");
  el("deposit-progress").textContent = confirmedAllowance
    ? "Allowance finalized. Review the deposit for the same amount."
    : "First approve the exact public allowance. Then review a separate deposit. Enter zero to revoke an allowance.";
  el("destination-title").textContent =
    action === "withdraw"
      ? "Public XIAN address"
      : action === "deposit"
        ? "One-time invoice (leave empty to deposit to yourself)"
        : "Recipient’s one-time invoice";
  el("prepare").textContent = estimate
    ? "Estimate and review allowance"
    : names[action];
}
function clearReview() {
  review = undefined;
  el("review-text").replaceChildren();
  el("review-checkpoint").replaceChildren();
  el<HTMLDetailsElement>("review-network").open = false;
  el("review-amount").textContent = "";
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
  field("fee-mode").value = "manual";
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
    preparing = id === "prepare";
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
      if (start === revision)
        hint(error instanceof Error ? error.message : String(error));
    } finally {
      if (start === revision) {
        busy = false;
        preparing = false;
        draw();
      }
    }
  });
}
function password(id = "password") {
  const value = field(id).value;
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
    "Private backup restored offline. Check finalized balance to find received XIAN.",
  );
});
bind(
  "configure",
  async () => {
    await run({ action: "configure", file: text("pin") });
    await status();
    hint("Validating node enabled.");
  },
  "Checking the validating node…",
);
bind("create", async () => {
  await run({ action: "create", password: password() });
  await status();
  hint(
    "Private wallet created. Save an encrypted backup in Manage private XIAN.",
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
    "Private wallet restored. Check finalized balance to find received XIAN.",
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
    hint("Invoice ready. Share it with one payer.");
  },
  "Creating your invoice…",
);
bind("save-invoice", async () => {
  download(
    readPrivateXianInvoice(field("invoice-result").value) + "\n",
    "xian-private-invoice.xmi",
    "text/plain",
  );
  hint("Invoice file prepared. Share it only with the payer.");
});
bind("copy-invoice", async () => {
  await navigator.clipboard.writeText(
    readPrivateXianInvoice(field("invoice-result").value),
  );
  hint("Invoice copied. Share it only with the payer.");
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
    hint(
      `Finalized balance: ${formatPrivateXianAmount(String(result.balance))} XIAN at height ${result.height}.`,
    );
  },
  "Checking finalized payments…",
);
bind("export", async () => {
  const { backup } = await run({ action: "export" });
  if (!backup) throw Error("No encrypted backup.");
  download(backup, "xian-private-wallet.json", "application/json");
  hint("Encrypted backup exported.");
});
el("amount").addEventListener("input", () => {
  confirmedAllowance = undefined;
  clearReview();
  draw();
});
el("fee-mode").addEventListener("change", () => {
  clearReview();
  draw();
});
el("recipient").addEventListener("input", () => {
  field("invoice-file").value = "";
});
bind(
  "check-allowance",
  async () => {
    const amount = parsePrivateXianAmount(text("amount"));
    const { allowance } = await run({ action: "depositAllowance" });
    if (allowance !== amount)
      throw Error(
        "The current public allowance does not equal this amount. Review an exact allowance first.",
      );
    confirmedAllowance = amount;
    hint("Exact allowance verified. Review the deposit.");
  },
  "Checking the funded account’s allowance…",
);
bind(
  "prepare",
  async () => {
    const operation = op();
    const amount = parsePrivateXianAmount(
      text("amount"),
      8,
      operation === "allowance",
    );
    const chi = text("chi");
    const estimate =
      operation === "allowance" && field("fee-mode").value === "estimate";
    if (
      !estimate &&
      (!/^[1-9][0-9]*$/.test(chi) || !Number.isSafeInteger(Number(chi)))
    )
      throw Error("Enter a positive maximum fee budget in chi.");
    const entered = field("recipient").value;
    const recipient =
      operation === "allowance"
        ? ""
        : operation === "withdraw"
          ? entered.trim()
          : operation === "deposit" && !entered
            ? ""
            : readPrivateXianInvoice(entered);
    if (operation === "deposit" && amount !== confirmedAllowance)
      throw Error("Review the exact allowance for this amount first.");
    const result = await run({
      action: "prepare",
      password: password(),
      intent: {
        op: operation,
        recipient,
        amount,
        chi: estimate ? "estimate" : Number(chi),
      },
    });
    if (!result.review) throw Error("No prepared payment.");
    review = result.review;
    el("review-title").textContent = names[review.op];
    el("review-amount").textContent =
      formatPrivateXianAmount(review.amount) + " XIAN";
    const detail = el("review-text");
    detail.replaceChildren();
    const rows: Array<[string, string]> = [
      ["Destination", review.recipient || "Your private wallet"],
      ["Public fee payer", review.sender],
      [
        "Maximum fee budget",
        review.chi + " chi · half of unused chi is charged",
      ],
      ["Network", review.scope.chain_id],
      ["Pool", review.scope.pool_id],
      ["Finalized source height", review.height],
    ];
    if (review.recipient.startsWith("xmi1:"))
      rows.splice(1, 0, [
        "Invoice fingerprint",
        privateXianInvoiceFingerprint(review.recipient),
      ]);
    for (const [label, value] of rows) {
      const term = document.createElement("dt"),
        entry = document.createElement("dd");
      term.textContent = label;
      if (label === "Destination" && value.startsWith("xmi1:")) {
        const details = document.createElement("details"),
          summary = document.createElement("summary"),
          code = document.createElement("code");
        summary.textContent = "Show full one-time invoice";
        code.textContent = value;
        details.append(summary, code);
        entry.append(details);
      } else entry.textContent = value;
      (["Network", "Pool", "Finalized source height"].includes(label)
        ? el("review-checkpoint")
        : detail
      ).append(term, entry);
    }
    hint("Review the destination and fee budget before confirming.");
    requestAnimationFrame(() => {
      if (review) {
        el("review-title").focus({ preventScroll: true });
        window.scrollTo(0, 0);
      }
    });
  },
  "Preparing the transaction on this device…",
);
async function showReceipt(receipt: PrivateWalletResult["receipt"]) {
  if (!receipt) throw Error("Missing transaction receipt.");
  await status();
  if (receipt.finalized) {
    confirmedAllowance =
      !receipt.failed &&
      submitted?.op === "allowance" &&
      submitted.amount !== "0"
        ? submitted.amount
        : undefined;
    submitted = undefined;
    if (!receipt.failed && !confirmedAllowance) {
      field("amount").value = "";
      field("recipient").value = "";
      field("invoice-file").value = "";
    }
  }
  hint(
    `${receipt.failed ? "Failed on chain" : receipt.finalized ? "Finalized" : "Submitted · waiting for finality"} · ${receipt.hash}`,
  );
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
  "Submitting the approved transaction…",
);
bind("cancel", async () => {
  clearReview();
  await run({ action: "cancel" });
  hint("Review cancelled. Nothing submitted.");
});
el("abort-prepare").addEventListener("click", async () => {
  if (!preparing) return;
  const start = ++revision;
  preparing = false;
  clearReview();
  draw();
  hint("Preparation cancelled. The wallet has not signed a transaction.");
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
      hint(profile.configured ? "" : "Private XIAN is disabled.");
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
