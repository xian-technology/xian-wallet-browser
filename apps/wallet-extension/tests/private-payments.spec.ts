import { expect, test } from "@playwright/test";
import {
  cleanupExtension,
  createWalletInPopup,
  launchExtension,
  openExtensionPage,
  sendRuntimeMessage,
  startMockRpcServer,
} from "./helpers";

test("packaged private route requires a pinned pool, preserves its encrypted backup and reviews a real local deposit", async () => {
  test.setTimeout(210_000);
  const rpc = await startMockRpcServer({ chiEstimate: 1999 });
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "test-password");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Validating node",
      expectedChainId: rpc.chainId,
      rpcUrl: rpc.url,
      dashboardUrl: rpc.url,
    });
    await popup.reload();
    await popup.getByRole("button", { name: "Home", exact: true }).click();
    await popup.locator("[data-go-send]").click();
    await popup.locator("#simple-to").fill("xmi1:incomplete");
    await popup.locator("#simple-amount").fill("1");
    await popup.getByRole("button", { name: "Review", exact: true }).click();
    await expect(popup.locator(".flash-toast")).toContainText(
      "Choose Send privately",
    );
    await expect(popup.getByText("Transaction summary")).toBeHidden();
    await popup.getByRole("button", { name: "Back", exact: true }).click();
    await popup.getByRole("button", { name: "Receive", exact: true }).click();
    const opened = context.waitForEvent("page");
    await popup
      .getByRole("link", { name: "Receive privately" })
      .click();
    const page = await opened;
    await expect(page.locator("#status")).toContainText("not turned on");
    await expect(page.locator("#node")).toContainText(rpc.url);
    await expect(page.locator("#create")).toBeHidden();
    await expect(
      page.getByRole("heading", { name: "Receive privately" }),
    ).toBeVisible();
    const pin = {
      version: 1,
      trust: "validating-node",
      chain_id: rpc.chainId,
      pool_id: "a".repeat(64),
      first_block_hash: "b".repeat(64),
      rpc_url: rpc.url,
    };
    await context.serviceWorkers()[0]!.evaluate(
      ({ pin, root, proofs }) => {
        const original = globalThis.fetch.bind(globalThis);
        globalThis.fetch = (async (input, init) => {
          if (
            new URL(input instanceof Request ? input.url : String(input))
              .origin !== new URL(pin.rpc_url).origin ||
            init?.method !== "POST"
          )
            return original(input, init);
          const req = JSON.parse(String(init.body)),
            path = req.params.path;
          let result;
          if (req.method === "commit")
            result = {
              signed_header: {
                commit: { height: req.params.height, block_id: { hash: pin.first_block_hash } },
                header: { height: req.params.height, chain_id: pin.chain_id, app_hash: root },
              },
            };
          else if (req.method === "abci_query" && ["/matrict/status", "/matrict/status/proof=1"].includes(path)) {
            const state = {
              enabled: !(globalThis as { noPool?: boolean }).noPool,
              suite: "xian-matrict-n50-v1",
              chain_id: pin.chain_id,
              pool_id: pin.pool_id,
              height: 2,
              app_hash: root,
              proofs,
              note_count: 0,
              serial_count: 0,
            };
            result = {
              response: {
                code: 0,
                height: "2",
                value: btoa(JSON.stringify(state)),
              },
            };
          } else if (req.method === "abci_query" && path === "/get/__fee_policy") {
            result = { response: {
              code: 0, height: "2", info: "dict", key: btoa("__fee_policy"),
              value: btoa(JSON.stringify({tx_fee_mode: "paid_metered", max_tx_chi: 2000, max_block_chi: 8000})),
            } };
          } else throw Error("Unexpected remote request from private wallet");
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: req.id, result }),
            { status: 200 },
          );
        }) as typeof fetch;
      },
      { pin, root: "91336857fade9708c878493662e718a3a16fd54495d4317a456ef9b702c3b9dc", proofs: [
        "0kuJCKplOCBc6a63PbDqu0vWZR3HU2U09AWLOgB5+1JB4e/LbT61j9+ZC5TynjtAKkOQiTk9t9dQvf3WvHiRxQ==",
        "dM0qJegty9c4S3/hjkF199LmTSHWjV4y0bCIxxhV8+Wq3SICEJAqyHVr0WEYwcnqjGyT1dH+9ZrRB7F0o6yOY7cUV7r1sZp0tLfj/Yuk8EpWhcPSFEWPMRRhn+XyGu8F",
        "dM0qJegty9c4S3/hjkF199LmTSHWjV4y0bCIxxhV8+Wq3SICEJAqyHVr0WEYwcnqjGyT1dH+9ZrRB7F0o6yOYxexzoSLnqxN5SMfeDpu13CKYSA9HJCVdXy1XkIcx/Kj",
        "0kuJCKplOCBc6a63PbDqu0vWZR3HU2U09AWLOgB5+1LsuE8EDIHov1QHGv7bVVAtlgWItQJ7hdPomX+gEh9AgQ=="
      ] },
    );
    await page.getByText("Use a profile from the node operator").click();
    await page
      .locator("#pin")
      .fill(JSON.stringify({ ...pin, pool_id: "c".repeat(64) }));
    await page.locator("#configure").click();
    await expect(page.locator("#status")).toContainText("mismatch");
    const setPool = (noPool: boolean) =>
      context.serviceWorkers()[0]!.evaluate((value) => {
        (globalThis as { noPool?: boolean }).noPool = value;
      }, noPool);
    await setPool(true);
    await page.locator("#turn-on").click();
    await expect(page.locator("#status")).toHaveText(
      "This network has no private XIAN.",
    );
    await setPool(false);
    await page.locator("#turn-on").click();
    await expect(page.locator("#status")).toContainText("is on");
    const password = "private-test-password";
    await page.locator("#create").click();
    await expect(page.locator("#status")).toHaveText(
      "Enter the password of your private wallet.",
    );
    await page.locator("#password").fill("short");
    await page.locator("#create").click();
    await expect(page.locator("#status")).toContainText("at least 12 characters");
    await page.locator("#password").fill(password);
    await page.locator("#create").click();
    await expect(page.locator("#status")).toContainText("created", {
      timeout: 45_000,
    });
    await page.locator("#password").fill(password);
    await page.locator("#invoice").click();
    await expect(page.locator("#invoice-result")).toHaveValue(/^xmi1:/, {
      timeout: 45_000,
    });
    await page.setViewportSize({ width: 320, height: 680 });
    const fingerprint = page.locator("#invoice-fingerprint");
    expect(
      await fingerprint.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth &&
          element.scrollHeight <= element.clientHeight,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 420, height: 780 });
    const { backup } = await sendRuntimeMessage<{ backup: string }>(page, {
      type: "wallet_private_payments",
      input: { action: "export" },
    });
    expect(JSON.parse(backup)).toMatchObject({
      format: "xian-matrict-wallet-v1",
    });
    expect(backup).not.toContain(password);
    const invoice = await page.locator("#invoice-result").inputValue();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save invoice (.xmi)" }).click();
    expect((await download).suggestedFilename()).toBe(
      "xian-private-invoice.xmi",
    );
    await page.locator("#manage-link").click();
    await page.getByRole("link", { name: "Send privately" }).click();
    await expect(page.locator("#invoice-file")).toBeVisible();
    await page.locator("#invoice-file").setInputFiles({
      name: "huge.xmi",
      mimeType: "text/plain",
      buffer: Buffer.alloc(32769),
    });
    await expect(page.locator("#status")).toContainText("too large");
    await page.locator("#invoice-file").setInputFiles({
      name: "cut.xmi",
      mimeType: "text/plain",
      buffer: Buffer.from("xmi1:incomplete"),
    });
    await expect(page.locator("#status")).toContainText("one complete");
    await page.locator("#invoice-file").setInputFiles({
      name: "payment.xmi",
      mimeType: "text/plain",
      buffer: Buffer.from(invoice + "\r\n"),
    });
    await expect(page.locator("#recipient")).toHaveValue(invoice);
    await page.locator("#manage-link").click();
    await page.getByRole("link", { name: "Add XIAN" }).click();
    await expect(page.locator("#prepare")).toBeVisible();
    await expect(page.locator("#password")).toBeHidden();
    const allowanceSims = () =>
      rpc.requests.flatMap((request) => {
        const match = decodeURIComponent(request).match(
          /\/simulate_tx\/([0-9a-f]+)/i,
        );
        if (!match) return [];
        const payload = JSON.parse(
          Buffer.from(match[1]!, "hex").toString("utf8"),
        );
        return payload.contract === "currency" && payload.function === "approve"
          ? [payload]
          : [];
      });
    expect(allowanceSims()).toHaveLength(0);
    await page.locator("#amount").fill("0.00000013");
    await page.getByText("Fee limit").click();
    await page.locator("#chi").fill("2001");
    await page.locator("#prepare").click();
    await expect(page.locator("#status")).toContainText("2000");
    await expect(page.locator("#review")).toBeHidden();
    expect(allowanceSims()).toHaveLength(0);
    await page.locator("#chi").fill("2000");
    await page.locator("#prepare").click();
    await expect(page.locator("#review-amount")).toContainText(
      "0.00000013 XIAN",
      { timeout: 45_000 },
    );
    await expect(page.locator("#review-text")).toContainText("2,000");
    await expect(page.locator("#review-title")).toHaveText(
      "Step 1 of 2: give permission",
    );
    await page.locator("#cancel").click();
    await expect(page.locator("#status")).toContainText("Nothing was sent");
    expect(allowanceSims()).toHaveLength(0);
    await page.locator("#chi").fill("");
    await page.locator("#prepare").click();
    await expect(page.locator("#review-text")).toContainText("2,000");
    expect(allowanceSims()).toHaveLength(1);
    expect(allowanceSims()[0]).toMatchObject({
      contract: "currency",
      function: "approve",
      kwargs: { to: "con_native_shielded_pool" },
    });
    await page.locator("#cancel").click();
    await expect(page.locator("#status")).toContainText("Nothing was sent");

    await page.locator("#manage-link").click();
    await page.getByRole("link", { name: "Receive privately" }).click();
    await expect(page.locator("#invoice")).toBeVisible();
    await page.locator("#password").fill(password);
    await page.locator("#invoice").click();
    await expect(page.locator("#invoice-result")).toHaveValue(/^xmi1:/);
    await expect(page.locator("#invoice-fingerprint")).toHaveValue(
      /^[a-f0-9]{64}$/,
    );
    const prepared = await sendRuntimeMessage<{ review: { id: string } }>(
      page,
      {
        type: "wallet_private_payments",
        input: {
          action: "prepare",
          password,
          intent: { op: "allowance", amount: "13", recipient: "", chi: 2000 },
        },
      },
    );
    await sendRuntimeMessage(popup, { type: "wallet_add_account" });
    await expect(page.locator("#status")).toContainText(
      "account or network changed",
    );
    await expect(page.locator("#invoice-result")).toHaveValue("");
    await expect(page.locator("#invoice-fingerprint")).toHaveValue("");
    await sendRuntimeMessage(popup, {
      type: "wallet_switch_account",
      index: 0,
    });
    await expect(
      sendRuntimeMessage(page, {
        type: "wallet_private_payments",
        input: { action: "approve", id: prepared.review.id },
      }),
    ).rejects.toThrow(/review/i);
    await sendRuntimeMessage(popup, { type: "wallet_lock" });
    await expect(page.locator("#status")).toContainText("locked");
    await expect(page.locator("#invoice-result")).toHaveValue("");
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("reopening an approved payment keeps the receipt pending until the node reports a terminal result", async () => {
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    await context.addInitScript(() => {
      if (location.pathname !== "/private-payments.html") return;
      const hash = "A".repeat(64);
      chrome.runtime.sendMessage = ((message, reply) => {
        if (message.type !== "wallet_private_payments")
          throw Error("Unexpected wallet action");
        const action = message.input.action;
        if (action === "status") {
          reply({
            ok: true,
            result: {
              configured: true,
              exists: true,
              ...(sessionStorage.getItem("terminal")
                ? {}
                : { pendingHash: hash }),
            },
          });
        } else if (action === "resume") {
          const second = sessionStorage.getItem("resumed") === "yes";
          sessionStorage.setItem("resumed", "yes");
          if (second) sessionStorage.setItem("terminal", "yes");
          reply({
            ok: true,
            result: { receipt: { hash, finalized: second, failed: second } },
          });
        } else throw Error("Only the already-approved payment can be resumed");
      }) as typeof chrome.runtime.sendMessage;
    });
    const page = await openExtensionPage(
      context,
      extensionId,
      "private-payments.html#send",
    );
    await expect(
      page.getByRole("heading", { name: "Waiting for confirmation" }),
    ).toBeVisible();
    await expect(page.locator("#prepare")).toBeHidden();
    await page.locator("#resume").click();
    await expect(page.locator("#status")).toContainText(
      "Check its status before trying again",
    );
    await page.reload();
    await expect(page.locator("#pending-hash")).toHaveText("A".repeat(64));
    await page.locator("#resume").click();
    await expect(page.locator("#status")).toContainText("The transaction failed");
    await expect(page.locator("#pending")).toBeHidden();
    await expect(page.locator("#prepare")).toHaveText("Review payment");
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});

test("cancelling while the worker prepares discards a late private review", async () => {
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    await context.addInitScript(() => {
      if (location.pathname !== "/private-payments.html") return;
      let prepared: ((value: unknown) => void) | undefined;
      chrome.runtime.sendMessage = ((message, reply) => {
        switch (message.input.action) {
          case "status":
            reply({ ok: true, result: { configured: true, exists: true } });
            break;
          case "prepare":
            prepared = reply;
            break;
          case "cancel":
            prepared?.({
              ok: true,
              result: { review: { id: "stale", amount: "1" } },
            });
            reply({ ok: true, result: {} });
            break;
          default:
            throw Error("Unexpected action");
        }
      }) as typeof chrome.runtime.sendMessage;
    });
    const page = await openExtensionPage(
      context,
      extensionId,
      "private-payments.html#withdraw",
    );
    await page.locator("#amount").fill("0.00000001");
    await expect(page.locator("#recipient")).toHaveAttribute("placeholder", "Leave empty for your own account");
    await page.locator("#recipient").fill("a".repeat(64));
    await page.locator("#password").fill("private-test-password");
    await page.locator("#prepare").click();
    await page.getByRole("button", { name: "Cancel preparation" }).click();
    await expect(page.locator("#status")).toContainText(
      "Nothing was signed",
    );
    await expect(page.locator("#review")).toBeHidden();
    await expect(page.locator("#approve")).toBeHidden();
    await expect(page.locator("#prepare")).toBeEnabled();
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});

/** Answers the page like the background would, and records what the page asked for. */
async function openWithWallet(hash: string, answers: Record<string, unknown[]>) {
  const extension = await launchExtension();
  await extension.context.addInitScript((answers) => {
    if (location.pathname !== "/private-payments.html") return;
    const asked: unknown[] = [];
    Object.assign(globalThis, { asked });
    chrome.runtime.sendMessage = ((message, reply) => {
      const { action } = message.input;
      if (action === "status")
        return reply({ ok: true, result: { configured: true, exists: true } });
      asked.push(message.input);
      const next = answers[action]?.shift();
      if (typeof next === "string") reply({ ok: false, error: { message: next } });
      else reply({ ok: true, result: next });
    }) as typeof chrome.runtime.sendMessage;
  }, answers);
  const page = await openExtensionPage(
    extension.context,
    extension.extensionId,
    `private-payments.html#${hash}`,
  );
  const asked = () =>
    page.evaluate(() => (globalThis as unknown as { asked: unknown[] }).asked);
  return { ...extension, page, asked };
}
const reviewOf = (op: string, amount: string, chi: number) => ({
  review: {
    id: "1", op, amount, chi, chiRate: 500, recipient: "", sender: "b".repeat(64), height: "18",
    scope: { chain_id: "test", pool: "con_native_shielded_pool", pool_id: "a".repeat(64) },
  },
});
const receipt = { receipt: { hash: "A".repeat(64), finalized: true } };

test("adding XIAN goes from the permission to the deposit without retyping", async () => {
  const { page, context, userDataDir } = await openWithWallet("deposit", {
    allowance: [{ allowance: "0" }],
    prepare: [reviewOf("allowance", "3000000000", 266), reviewOf("allowance", "0", 266), reviewOf("deposit", "3000000000", 5600)],
    approve: [receipt, receipt],
    cancel: [{}],
  });
  try {
    await page.locator("#amount").fill("30");
    await expect(page.locator("#password")).toBeHidden();
    await page.locator("#prepare").click();
    await expect(page.locator("#review-title")).toContainText("Step 1 of 2");
    await page.locator("#approve").click();
    await expect(page.locator("#step")).toContainText("Step 2 of 2");
    await expect(page.locator("#amount")).toHaveValue("30");
    await page.locator("#revoke").click();
    await expect(page.locator("#review-title")).toHaveText("Remove the permission");
    await page.locator("#cancel").click();
    await page.locator("#password").fill("private-test-password");
    await page.locator("#prepare").click();
    await expect(page.locator("#review-text")).toContainText("11.2 XIAN (5,600 chi)");
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});

test("a single piece of private XIAN can be prepared for spending where it stops a payment", async () => {
  const onePiece =
    "Your private XIAN is in one piece, and a payment needs two. Prepare it for spending first.";
  const { page, asked, context, userDataDir } = await openWithWallet("send", {
    prepare: [onePiece, reviewOf("deposit", "0", 5600)],
    approve: [receipt],
    balance: [
      { balance: "2200000000", spendable: "0", height: "18" },
      { balance: "2200000000", spendable: "1500000000", height: "19" },
    ],
  });
  try {
    await page.locator("#amount").fill("1");
    await page.locator("#recipient").fill("xmi1:incomplete");
    await page.locator("#password").fill("private-test-password");
    await page.locator("#prepare").click();
    await expect(page.locator("#status")).toContainText("one complete");
    await expect(page.locator("#one-piece")).toBeHidden();

    await page.goto(page.url().replace("#send", "#withdraw"));
    // The page clears its fields when it switches, so wait for the new one.
    await expect(page.locator("#title")).toHaveText("Withdraw XIAN");
    await page.locator("#amount").fill("1");
    await page.locator("#recipient").fill("b".repeat(64));
    await page.locator("#password").fill("private-test-password");
    await page.locator("#prepare").click();
    await expect(page.locator("#one-piece")).toBeVisible();
    await page.locator("#password").fill("private-test-password");
    await page.locator("#add-piece").click();
    await expect(page.locator("#review-title")).toHaveText("Prepare for spending");
    await page.locator("#approve").click();
    await expect(page.locator("#status")).toContainText("You can spend");
    await expect(page.locator("#one-piece")).toBeHidden();
    await expect(page.locator("#recipient")).toHaveValue("b".repeat(64));
    expect(await asked()).toContainEqual({
      action: "prepare", password: "private-test-password",
      intent: { op: "deposit", recipient: "", amount: "0", chi: 5600 },
    });

    await page.locator("#manage-link").click();
    await expect(page.locator("#title")).toHaveText("Manage private XIAN");
    await page.locator("#password").fill("private-test-password");
    await page.locator("#sync").click();
    await expect(page.locator("#balance-amount")).toHaveText("22 XIAN");
    await expect(page.locator("#one-piece")).toBeVisible();
    await page.locator("#password").fill("private-test-password");
    await page.locator("#sync").click();
    await expect(page.locator("#balance-note")).toContainText("up to 15 XIAN");
    await expect(page.locator("#one-piece")).toBeHidden();
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});
