import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { oldPhraseKeys, publicKeyFromPrivateKey, XianClient } from "@xian-tech/client";
import { mnemonicToSeedSync } from "@scure/bip39";

import {
  cleanupExtension,
  launchExtension,
  openExtensionPage,
  sendRuntimeMessage,
  startDappServer,
  startMockRpcServer,
  waitForApprovalPage,
  waitForInjectedProvider
} from "./helpers";

const KEY = "11".repeat(32);
const ADDRESS = publicKeyFromPrivateKey(KEY);
const PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const PASSWORD = "wallet password";
const FILE_PASSWORD = "password of the file";

/** Up to the home page of an imported account on the given network. */
async function importOld(popup: Page, rpcUrl: string, secret: { key: string } | { phrase: string }): Promise<void> {
  await popup.getByRole("button", { name: "I already have a wallet" }).click();
  if ("key" in secret) {
    await popup.getByRole("button", { name: "Private key" }).click();
    await popup.locator("#setup-private-key").fill(secret.key);
  } else {
    await popup.getByRole("button", { name: "Recovery phrase" }).click();
    await popup.locator("#setup-mnemonic").fill(secret.phrase);
  }
  await popup.locator("#setup-password").fill(PASSWORD);
  await popup.locator("#setup-confirm").fill(PASSWORD);
  await popup.locator("form button[type=submit]").click();
  await expect(popup.locator("[data-go-send]")).toBeVisible();
  await sendRuntimeMessage(popup, {
    type: "wallet_update_settings", networkName: "Xian", expectedChainId: await new XianClient({ rpcUrl }).getChainId(), rpcUrl, dashboardUrl: rpcUrl
  });
  await popup.reload();
}

/** The browser ends the background of an extension whenever it is idle. */
async function stopBackground(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await cdp.detach();
}

async function openProtectPage(context: BrowserContext, popup: Page): Promise<Page> {
  const opened = context.waitForEvent("page");
  await popup.getByRole("link", { name: "Protect your account" }).click();
  return opened;
}

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });

async function saveFile(page: Page): Promise<string> {
  await page.locator("#new-password").fill(FILE_PASSWORD);
  await page.locator("#new-password-again").fill(FILE_PASSWORD);
  const download = page.waitForEvent("download");
  await button(page, /^Save (backup file|the file again)$/).click();
  await expect(page.locator("#message")).toContainText("Now check that it opens");
  return (await download).path();
}

async function checkFile(page: Page, file: string, password = FILE_PASSWORD): Promise<void> {
  await page.locator("#file").setInputFiles(file);
  await page.locator("#file-password").fill(password);
  await button(page, "Check the file").click();
}

/** The whole way, with everything closed and the background stopped after every step. */
async function protect(context: BrowserContext, extensionId: string, popup: Page, cost: string): Promise<Page> {
  const restart = async (page: Page) => {
    await stopBackground(context, popup);
    await page.close();
    return openExtensionPage(context, extensionId, "protect.html");
  };
  let page = await openProtectPage(context, popup);
  await expect(page.locator("#description")).toContainText("needs new keys");
  await expect(button(page, `Protect account for ${cost} XIAN`)).toBeDisabled();
  await expect(button(page, "Check the file")).toBeDisabled();
  page = await restart(page);
  await saveFile(page);
  page = await restart(page);
  const file = await saveFile(page);
  page = await restart(page);
  await checkFile(page, file, "not the password");
  await expect(page.locator("#message")).toContainText("password is not right");
  await checkFile(page, file);
  await expect(page.locator("#message")).toContainText("has your new keys");
  page = await restart(page);
  await expect(page.locator(".facts")).toContainText("can't be undone");
  await button(page, `Protect account for ${cost} XIAN`).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Your account (gets its new keys|is protected)/);
  page = await restart(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your account is protected", { timeout: 30_000 });
  return page;
}

test("leads an imported old account to new keys and lets it send afterwards", async () => {
  test.slow();
  const node = await startMockRpcServer({ accountRegistry: "strict", oldAddresses: [ADDRESS], chiRate: 500, balances: { currency: "100" }, chiEstimate: 50, nextNonce: 0 });
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await importOld(popup, node.url, { key: `0x${KEY.toUpperCase()}` });
    await expect(popup.locator(".hero-balance")).toContainText("100");
    await popup.locator("[data-go-send]").click();
    await expect(popup.locator(".empty")).toContainText("needs new keys before it can send");
    await expect(popup.locator("#simple-to")).toHaveCount(0);

    await protect(context, extensionId, popup, "2");
    // One set of keys and one fee, whatever was closed on the way.
    expect(node.broadcastTransactions).toHaveLength(1);
    await expect(popup.locator("#simple-to")).toBeVisible();
    await popup.locator("#simple-to").fill("ab".repeat(32));
    await popup.locator("#simple-amount").fill("1");
    await button(popup, "Review").click();
    await button(popup, "Send Transaction").click();
    await expect(popup.locator(".flash-toast")).toContainText("Transaction finalized.");
    expect(node.broadcastTransactions.at(-1)!.metadata.tx_format).toBe("xian_account_v2");
  } finally {
    await cleanupExtension(context, userDataDir);
    await node.close();
  }
});

test("finds the listed account of a phrase and says what is missing", async () => {
  const listed = publicKeyFromPrivateKey(oldPhraseKeys(mnemonicToSeedSync(PHRASE), 0)[1]!);
  const node = await startMockRpcServer({ accountRegistry: "strict", oldAddresses: [listed], chiRate: 500, balances: { currency: "0.5" } });
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await importOld(popup, node.url, { phrase: PHRASE });
    await expect(popup.getByRole("link", { name: "Protect your account" })).toContainText("1.5 XIAN are missing");
    const page = await openProtectPage(context, popup);
    await expect(page.locator("#address")).toHaveText(listed);
    await expect(page.locator("form")).toHaveCount(0);
  } finally {
    await cleanupExtension(context, userDataDir);
    await node.close();
  }
});

test("answers a site with the reason and opens the page once", async () => {
  const node = await startMockRpcServer({ accountRegistry: "strict", oldAddresses: [ADDRESS], chiRate: 500, balances: { currency: "100" } });
  const site = await startDappServer();
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await importOld(popup, node.url, { key: KEY });
    const page = await context.newPage();
    await page.goto(site.url);
    await waitForInjectedProvider(page);
    const request = (method: string, params?: unknown[]) => page.evaluate(({ method, params }) =>
      (window as never as { xian: { provider: { request(input: unknown): Promise<unknown> } } }).xian.provider.request({ method, params })
        .then(() => "accepted", (error: Error) => error.message), { method, params });
    const before = new Set(context.pages());
    const connected = request("xian_requestAccounts");
    const approval = await waitForApprovalPage(context, before);
    await approval.locator("[data-approve]").click();
    expect(await connected).toBe("accepted");
    for (let i = 0; i < 2; i++) {
      expect(await request("xian_sendCall", [{ intent: { contract: "currency", function: "transfer", kwargs: { to: "x", amount: 1 }, chi: 100 } }]))
        .toMatch(/needs new keys before it can send/);
    }
    await expect.poll(() => context.pages().filter((open) => open.url().endsWith("/protect.html")).length).toBe(1);
  } finally {
    await cleanupExtension(context, userDataDir);
    await site.close();
    await node.close();
  }
});

test("protects an old account on a dev node", async () => {
  const rpcUrl = process.env.XIAN_LIVE_UPGRADE_RPC, key = process.env.XIAN_LIVE_UPGRADE_KEY;
  test.skip(!rpcUrl || !key, "requires a disposable strict node and the key of a listed address with XIAN");
  test.slow();
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await importOld(popup, rpcUrl!, { key: key! });
    await protect(context, extensionId, popup, "8.192");
    const client = new XianClient({ rpcUrl: rpcUrl! }), address = publicKeyFromPrivateKey(key!);
    expect(await client.getState("_accounts", "records", [address])).toMatchObject({ epoch: 0 });
    await popup.locator("[data-go-send]").click();
    await popup.locator("#simple-to").fill("ab".repeat(32));
    await popup.locator("#simple-amount").fill("1");
    await button(popup, "Review").click();
    await button(popup, "Send Transaction").click();
    await expect(popup.locator(".flash-toast")).toContainText("Transaction finalized.");
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});
