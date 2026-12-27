import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { XianAccount, XianClient } from "@xian-tech/client";

import { cleanupExtension, launchExtension, openExtensionPage, sendRuntimeMessage, startMockRpcServer } from "./helpers";

const PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const PASSWORD = "wallet password", FILE_PASSWORD = "password of the file";
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });
const heading = (page: Page) => page.getByRole("heading", { level: 1 });

/** A wallet from twelve words on the given network. */
async function restore(phrase: string, rpcUrl: string) {
  const { context, extensionId, userDataDir } = await launchExtension();
  const popup = await openExtensionPage(context, extensionId, "popup.html");
  await button(popup, "I already have a wallet").click();
  await button(popup, "Recovery phrase").click();
  await popup.locator("#setup-mnemonic").fill(phrase);
  await popup.locator("#setup-password").fill(PASSWORD);
  await popup.locator("#setup-confirm").fill(PASSWORD);
  await popup.locator("form button[type=submit]").click();
  await expect(popup.locator("[data-go-send]")).toBeVisible();
  await sendRuntimeMessage(popup, {
    type: "wallet_update_settings", networkName: "Xian", expectedChainId: await new XianClient({ rpcUrl }).getChainId(), rpcUrl, dashboardUrl: rpcUrl
  });
  await popup.reload();
  return { context, extensionId, popup, close: () => cleanupExtension(context, userDataDir) };
}

async function send(popup: Page): Promise<void> {
  await popup.reload();
  await popup.locator("[data-go-send]").click();
  await popup.locator("#simple-to").fill("ab".repeat(32));
  await popup.locator("#simple-amount").fill("1");
  await button(popup, "Review").click();
  await button(popup, "Send Transaction").click();
  await expect(popup.locator(".flash-toast")).toContainText("Transaction finalized.");
}

/** The browser ends the background of an extension whenever it is idle. */
async function stopBackground(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await cdp.detach();
}

async function chooseFile(page: Page, file: string, password: string): Promise<void> {
  await page.locator("#file").setInputFiles(file);
  await page.locator("#file-password").fill(password);
}

/** Other keys for the first account, and back from words and file in an empty browser. */
async function changeKeys(phrase: string, rpcUrl: string, cost: string): Promise<void> {
  const address = XianAccount.fromPhrase(phrase, 0).address;
  const first = await restore(phrase, rpcUrl);
  let second: Awaited<ReturnType<typeof restore>> | undefined;
  try {
    const { context, extensionId, popup } = first;
    await popup.getByRole("button", { name: "Settings" }).click();
    const opened = context.waitForEvent("page");
    await popup.getByRole("link", { name: "Change keys" }).click();
    let page = await opened;
    const restart = async () => {
      await stopBackground(context, popup);
      await page.close();
      page = await openExtensionPage(context, extensionId, "protect.html#keys");
    };
    await expect(page.locator("#description")).toContainText("the safe way is a new wallet");
    await expect(button(page, `Change keys for ${cost} XIAN`)).toBeDisabled();
    await page.locator("#new-password").fill(FILE_PASSWORD);
    await page.locator("#new-password-again").fill(FILE_PASSWORD);
    const download = page.waitForEvent("download");
    await button(page, "Save backup file").click();
    const file = await (await download).path();
    await expect(page.locator("#message")).toContainText("Now check that it opens");
    await restart();
    await chooseFile(page, file, "not the password");
    await button(page, "Check the file").click();
    await expect(page.locator("#message")).toContainText("doesn't open with this password");
    await chooseFile(page, file, FILE_PASSWORD);
    await button(page, "Check the file").click();
    await expect(page.locator("#message")).toContainText("has your new keys");
    await restart();
    await button(page, `Change keys for ${cost} XIAN`).click();
    await expect(heading(page)).toHaveText(/Your account gets its new keys|This account has other keys/);
    await restart();
    await expect(heading(page)).toHaveText("This account has other keys", { timeout: 30_000 });
    await send(popup);

    second = await restore(phrase, rpcUrl);
    await expect(second.popup.getByRole("link", { name: "The keys of this account were changed" })).toBeVisible();
    const notice = second.context.waitForEvent("page");
    await second.popup.getByRole("link", { name: "The keys of this account were changed" }).click();
    const other = await notice;
    await chooseFile(other, file, "not the password");
    await button(other, "Open the file").click();
    await expect(other.locator("#message")).toContainText("That password is not right.");
    await chooseFile(other, file, FILE_PASSWORD);
    await button(other, "Open the file").click();
    await expect(other.locator("#message")).toContainText("has the keys of this account");
    expect((await sendRuntimeMessage<{ publicKey: string }>(second.popup, { type: "wallet_get_popup_state" })).publicKey).toBe(address);
    await send(second.popup);
  } finally {
    await first.close();
    await second?.close();
  }
}

test("gives an account of the phrase other keys, and brings it back from words and file", async () => {
  test.slow();
  const { address, record } = XianAccount.fromPhrase(PHRASE, 0);
  const node = await startMockRpcServer({ accountRegistry: "strict", accountRecords: { [address]: record }, chiRate: 500, balances: { currency: "100" }, chiEstimate: 50, nextNonce: 0 });
  try {
    await changeKeys(PHRASE, node.url, "2");
    expect(node.broadcastTransactions.map(({ payload }) => payload.function)).toEqual(["rotate", "transfer", "transfer"]);
  } finally {
    await node.close();
  }
});

test("offers a new wallet to an account that never sent anything", async () => {
  const node = await startMockRpcServer({ accountRegistry: "strict", accountRecords: {}, chiRate: 500, balances: { currency: "100" } });
  const wallet = await restore(PHRASE, node.url);
  try {
    const page = await openExtensionPage(wallet.context, wallet.extensionId, "protect.html#keys");
    await expect(page.locator("#description")).toContainText("never sent anything");
    await expect(page.locator("#description")).toContainText("create a new wallet and send everything there");
    await expect(page.locator("form")).toHaveCount(0);
  } finally {
    await wallet.close();
    await node.close();
  }
});

test("changes the keys of an account on a dev node", async () => {
  const rpcUrl = process.env.XIAN_LIVE_KEYS_RPC, phrase = process.env.XIAN_LIVE_KEYS_PHRASE;
  test.skip(!rpcUrl || !phrase, "requires a disposable strict node and a phrase whose first account has XIAN and has sent something");
  test.slow();
  await changeKeys(phrase!, rpcUrl!, "8.192");
  const { address } = XianAccount.fromPhrase(phrase!, 0);
  expect(await new XianClient({ rpcUrl: rpcUrl! }).getState("_accounts", "records", [address])).toMatchObject({ epoch: 1 });
});
