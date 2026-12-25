import { readFile, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import {
  describePrivatePayment,
  formatPrivateXianAmount,
  parsePrivateXianAmount,
  type PrivatePaymentOperation,
} from "@xian-tech/client/matrict-product";
import { expect, test, type Page } from "@playwright/test";
import {
  cleanupExtension,
  createWalletInPopup,
  launchExtension,
  openExtensionPage,
  sendRuntimeMessage,
} from "./helpers";

const location = process.env.XIAN_PRIVATE_WALLET_FIXTURE;
test.skip(!location, "Requires a disposable funded local validator profile");
test("fund a private account, pay with change, restore on a clean installation and withdraw through the extension", async () => {
  test.setTimeout(900_000);
  const env = JSON.parse(await readFile(location!, "utf8"));
  expect(new URL(env.rpc_url).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  const pin = {
    version: 1,
    trust: "validating-node",
    rpc_url: env.rpc_url,
    chain_id: env.chain_id,
    first_block_hash: env.first_block_hash,
    pool_id: env.pool_id,
  };
  const policyQuery = new URL("/abci_query", env.rpc_url);
  policyQuery.searchParams.set("path", JSON.stringify("/get/__fee_policy"));
  const policyResponse = (await (await fetch(policyQuery)).json()).result.response;
  expect(policyResponse.code).toBe(0);
  const policy = JSON.parse(Buffer.from(policyResponse.value, "base64").toString("utf8"));
  const maxTxChi = policy.max_tx_chi;
  expect(Number.isSafeInteger(maxTxChi) && maxTxChi > 0).toBe(true);
  const secret = randomBytes(16).toString("hex"),
    outer = randomBytes(16).toString("hex");
  const active = await readFile(env.active_backup, "utf8"),
    password = (await readFile(env.password_file, "utf8")).trimEnd();
  const contexts: Array<Awaited<ReturnType<typeof launchExtension>>> = [];
  const receipts: Array<{
    op: string;
    amount: string;
    hash: string;
    height: string;
    reviewed_chi: number;
    fee_mode: string;
  }> = [];
  async function capture(page: Page, name: string) {
    if (process.env.XIAN_PRIVATE_WALLET_SCREENSHOTS)
      await page.screenshot({
        path: process.env.XIAN_PRIVATE_WALLET_SCREENSHOTS + "/" + name + ".png",
      });
  }
  async function open(offline?: string) {
    const ext = await launchExtension();
    contexts.push(ext);
    ext.context.setDefaultTimeout(60_000);
    const popup = await openExtensionPage(
      ext.context,
      ext.extensionId,
      "popup.html",
    );
    await createWalletInPopup(popup, outer);
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Local validation",
      expectedChainId: env.chain_id,
      rpcUrl: env.rpc_url,
      dashboardUrl: env.rpc_url,
    });
    await sendRuntimeMessage(popup, {
      type: "wallet_account_security",
      input: { action: "restore", file: active, password },
    });
    await popup.reload();
    await popup.getByRole("button", { name: "Home", exact: true }).click();
    await popup.getByRole("button", { name: "Receive", exact: true }).click();
    const opened = ext.context.waitForEvent("page");
    await popup.getByRole("link", { name: "Receive privately" }).click();
    const page = await opened;
    if (offline) {
      await page.getByText("Use a profile from the node operator").click();
      await page.locator("#pin").fill(JSON.stringify(pin));
      await page.locator("#offline-password").fill(secret);
      await page.locator("#offline-file").setInputFiles({
        name: "private.json",
        mimeType: "application/json",
        buffer: Buffer.from(offline),
      });
      await page.locator("#offline-restore").click();
      await expect(page.locator("#status")).toContainText("wallet restored", {
        timeout: 60_000,
      });
    } else {
      await page.locator("#turn-on").click();
      await expect(page.locator("#status")).toContainText("Private XIAN is on", {
        timeout: 60_000,
      });
      await page.locator("#password").fill(secret);
      await page.locator("#create").click();
      await expect(page.locator("#status")).toContainText("created", {
        timeout: 60_000,
      });
    }
    return page;
  }
  async function view(page: Page, name: string) {
    if (!page.url().endsWith("#manage"))
      await page.locator("#manage-link").click();
    if (name !== "Manage private XIAN")
      await page.getByRole("link", { name, exact: true }).click();
    await expect(
      page.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
  }
  async function transfer(page: Page, op: string, amount: string, to: string) {
    if (op === "deposit") {
      // A reopened tab must continue using the confirmed, exact on-chain allowance.
      await page.reload();
      await page.locator("#amount").fill(amount);
      await page.locator("#prepare").click();
      await expect(page.locator("#step")).toContainText("Step 2 of 2", {
        timeout: 90_000,
      });
    } else {
      await view(
        page,
        op === "allowance"
          ? "Add XIAN"
          : op === "withdraw"
            ? "Withdraw XIAN"
            : "Send privately",
      );
      await page.locator("#amount").fill(amount);
    }
    if (to) await page.locator("#recipient").fill(to);
    const estimated = op === "allowance" && amount === "0.00000002";
    if (!estimated)
      await page.locator("#fee").evaluate((box: HTMLDetailsElement) => (box.open = true));
    const manual = op === "allowance" ? 420 : op === "deposit" ? 5600 : 44000;
    if (op === "deposit" && amount === "0.00000002") {
      await page.locator("#password").fill(secret);
      await page.locator("#chi").fill(String(maxTxChi + 1));
      await page.locator("#prepare").click();
      await expect(page.locator("#status")).toContainText(`${maxTxChi} chi`);
      await expect(page.locator("#review")).toBeHidden();
    }
    if (!estimated)
      await page
        .locator("#chi")
        .fill(String(Math.min(manual, env.max_chi ?? maxTxChi, maxTxChi)));
    if (op !== "allowance") await page.locator("#password").fill(secret);
    await page.locator("#prepare").click();
    await expect(page.locator("#review")).toBeVisible({ timeout: 120_000 });
    await expect(page.locator("#review-text")).toContainText(env.sender);
    await expect(page.locator("#review-amount")).toHaveText(
      formatPrivateXianAmount(parsePrivateXianAmount(amount)) + " XIAN",
    );
    const budget = await page
      .locator("#review-text dt")
      .filter({ hasText: "Highest fee" })
      .locator("+ dd")
      .innerText();
    const reviewedChi = Number(budget.match(/([\d,]+) chi/)![1]!.replaceAll(",", ""));
    expect(reviewedChi).toBeLessThanOrEqual(maxTxChi);
    await capture(page, estimated ? "estimated-allowance" : op + "-review");
    await page.locator("#approve").click();
    await expect(page.locator("#receipt")).toHaveText(
      /^Transaction [0-9a-f]+$/i,
      { timeout: 120_000 },
    );
    await expect(page.locator("#status")).toHaveText(
      describePrivatePayment({
        op: op as PrivatePaymentOperation,
        amount: parsePrivateXianAmount(amount),
      }).done,
    );
    const hash = (await page.locator("#receipt").innerText()).split(" ")[1]!;
    const lookup = await fetch(env.rpc_url + "/tx?hash=0x" + hash);
    const { result } = await lookup.json();
    expect(result.hash).toBe(hash);
    expect(result.tx_result.code).toBe(0);
    if (op === "transfer") {
      const popup = page
        .context()
        .pages()
        .find((p) => p.url().endsWith("/popup.html"))!;
      await popup.getByRole("button", { name: "Back", exact: true }).click();
      await popup
        .getByRole("button", { name: "Activity", exact: true })
        .click();
      await popup
        .locator(`[data-select-tx="${hash}"]`)
        .click({ timeout: 60_000 });
      await expect(
        popup.locator(".statement", { hasText: "Private XIAN payment" }),
      ).toBeVisible();
      await expect(popup.getByText("Public fee payer")).toBeVisible();
      await expect(
        popup.getByRole("heading", { name: "Other arguments" }),
      ).toBeHidden();
      await capture(popup, "activity-receipt");
    }
    receipts.push({
      op,
      amount,
      hash,
      height: result.height,
      reviewed_chi: reviewedChi,
      fee_mode: estimated ? "estimate" : "manual",
    });
    console.info(`Confirmed ${op} ${amount} at ${result.height}`);
  }
  async function invoice(page: Page) {
    await view(page, "Receive privately");
    await page.locator("#password").fill(secret);
    await page.locator("#invoice").click();
    await expect(page.locator("#status")).toContainText("one payer", {
      timeout: 60_000,
    });
    await capture(page, "receive-invoice");
    return page.locator("#invoice-result").inputValue();
  }
  async function balance(page: Page, atoms: number) {
    await view(page, "Manage private XIAN");
    await page.locator("#password").fill(secret);
    await page.locator("#sync").click();
    await expect(page.locator("#balance-amount")).toHaveText(
      `${formatPrivateXianAmount(String(atoms))} XIAN`,
      { timeout: 90_000 },
    );
  }
  try {
    const alice = await open(),
      bob = await open();
    // One additional confirmed pair lets the recipient later spend a one-note payment with change.
    await transfer(bob, "allowance", "0.00000002", "");
    await transfer(bob, "deposit", "0.00000002", "");
    const imported = (
      await sendRuntimeMessage<{ backup: string }>(bob, {
        type: "wallet_private_payments",
        input: { action: "export" },
      })
    ).backup;
    const receiver = await invoice(bob);
    await transfer(alice, "allowance", "0.00000300", "");
    await transfer(alice, "deposit", "0.00000300", "");
    await transfer(alice, "transfer", "0.00000100", receiver);
    await balance(alice, 200);
    await cleanupExtension(contexts[1]!.context, contexts[1]!.userDataDir);
    contexts.splice(1, 1);
    const restored = await open(imported);
    console.info(
      "Clean wallet restored earlier encrypted private backup offline",
    );
    await balance(restored, 102);
    await transfer(restored, "withdraw", "0.00000050", env.withdraw_to);
    await balance(restored, 52);
    if (process.env.XIAN_PRIVATE_WALLET_RECEIPT)
      await writeFile(
        process.env.XIAN_PRIVATE_WALLET_RECEIPT,
        JSON.stringify(
          {
            chain_id: env.chain_id,
            pool_id: env.pool_id,
            first_block_hash: env.first_block_hash,
            spender: env.sender,
            withdraw_recipient: env.withdraw_to,
            receipts,
            max_tx_chi: maxTxChi,
            rejected_deposit_chi: maxTxChi + 1,
            final_private_balances_atomic: { sender: 200, recipient: 52 },
          },
          null,
          2,
        ),
      );
  } finally {
    for (const ctx of contexts)
      await cleanupExtension(ctx.context, ctx.userDataDir);
  }
});
