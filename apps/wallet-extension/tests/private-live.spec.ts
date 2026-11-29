import { readFile, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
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
  const secret = randomBytes(16).toString("hex"),
    outer = randomBytes(16).toString("hex");
  const active = await readFile(env.active_backup, "utf8"),
    password = (await readFile(env.password_file, "utf8")).trimEnd();
  const contexts: Array<Awaited<ReturnType<typeof launchExtension>>> = [];
  const receipts: Array<{ op: string; amount: string; hash: string; height:string }> = [];
  async function open(offline?: string) {
    const ext = await launchExtension();
    contexts.push(ext);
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
    const page = await openExtensionPage(
      ext.context,
      ext.extensionId,
      "private-payments.html",
    );
    await page.locator("#pin").fill(JSON.stringify(pin));
    if (offline) {
      await page.locator("#offline-password").fill(secret);
      await page.locator("#offline-file").setInputFiles({
        name: "private.json",
        mimeType: "application/json",
        buffer: Buffer.from(offline),
      });
      await page.locator("#offline-restore").click();
      await expect(page.locator("#status")).toContainText("restored offline", {
        timeout: 60_000,
      });
    } else {
      await page.locator("#configure").click();
      await expect(page.locator("#status")).toContainText("enabled", {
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
  async function transfer(page: Page, op: string, amount: string, to: string) {
    await page.locator("#operation").selectOption(op);
    await page.locator("#amount").fill(amount);
    if (op !== "allowance") await page.locator("#recipient").fill(to);
    await page.locator("#chi").fill(String(env.max_chi ?? 200000));
    await page.locator("#password").fill(secret);
    await page.locator("#prepare").click();
    await expect(page.locator("#review")).toBeVisible({ timeout: 120_000 });
    await expect(page.locator("#review-text")).toContainText(env.sender);
    await page.locator("#approve").click();
    await expect(page.locator("#status")).toHaveText(
      /^Finalized · [0-9a-f]+$/i,
      { timeout: 120_000 },
    );
    const hash = (await page.locator("#status").innerText()).split(" · ")[1]!;
    const lookup=await fetch(env.rpc_url+"/tx?hash=0x"+hash);
    const {result}=await lookup.json();
    expect(result.hash).toBe(hash);expect(result.tx_result.code).toBe(0);
    receipts.push({op,amount,hash,height:result.height});
    console.info(`Confirmed ${op} ${amount} at ${result.height}`);
  }
  async function invoice(page: Page) {
    await page.locator("#password").fill(secret);
    await page.locator("#invoice").click();
    await expect(page.locator("#status")).toContainText("one sender", {
      timeout: 60_000,
    });
    return page.locator("#invoice-result").inputValue();
  }
  async function balance(page: Page, atoms: number) {
    await page.locator("#password").fill(secret);
    await page.locator("#sync").click();
    await expect(page.locator("#status")).toContainText(
      `Finalized balance: ${atoms} atomic`,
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
    console.info("Clean wallet restored earlier encrypted private backup offline");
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
