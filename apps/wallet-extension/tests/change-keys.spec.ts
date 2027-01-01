import { writeFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import { XianAccount, XianClient } from "@xian-tech/client";

import { cleanupExtension, connect, launchExtension, openExtensionPage, sendRuntimeMessage, startMockRpcServer, stopBackground } from "./helpers";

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
  await connect(popup, { url: rpcUrl });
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

async function chooseFile(page: Page, file: string, password: string, id = "file"): Promise<void> {
  await page.locator(`#${id}`).setInputFiles(file);
  await page.locator(`#${id}-password`).fill(password);
}

/** The file alone, without its phrase: from the first page of an empty browser to other keys once more. */
async function openInNewWallet(file: string, address: string, rpcUrl: string, cost: string): Promise<void> {
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await button(popup, "I already have a wallet").click();
    await button(popup, "Backup file").click();
    await popup.locator("#setup-backup-file").setInputFiles(file);
    await expect(heading(popup)).toHaveText("Create wallet");
    await expect(popup.locator("form")).toContainText("Your file holds one account");
    await popup.locator("#setup-password").fill(PASSWORD);
    await popup.locator("#setup-confirm").fill(PASSWORD);
    await popup.locator("form button[type=submit]").click();
    await popup.getByRole("button", { name: "Later" }).click();
    await connect(popup, { url: rpcUrl });

    const opened = context.waitForEvent("page");
    await popup.getByRole("link", { name: "Open your account file" }).click();
    let page = await opened;
    const whole = test.info().outputPath("whole-wallet.json");
    await writeFile(whole, JSON.stringify(await sendRuntimeMessage(popup, { type: "wallet_export", password: FILE_PASSWORD })));
    await chooseFile(page, whole, FILE_PASSWORD);
    await button(page, "Open the account").click();
    await expect(page.locator("#message")).toContainText("the backup of a whole wallet");
    await chooseFile(page, file, "not the password");
    await button(page, "Open the account").click();
    await expect(page.locator("#message")).toContainText("password is not right");
    await chooseFile(page, file, FILE_PASSWORD);
    await button(page, "Open the account").click();
    await expect(heading(page)).toHaveText("Your account is here");
    await popup.reload();
    await expect(popup.locator(".header-account")).toContainText("Recovered account");
    await expect(popup.getByRole("link", { name: "Open your account file" })).toHaveCount(0);
    expect((await sendRuntimeMessage<{ publicKey: string }>(popup, { type: "wallet_get_popup_state" })).publicKey).toBe(address);

    await page.close();
    page = await openExtensionPage(context, extensionId, "protect.html#keys");
    await expect(page.locator("#description")).not.toContainText("recovery phrase");
    await button(page, "Start").click();
    await page.locator("#new-password").fill("another file password");
    await page.locator("#new-password-again").fill("another file password");
    const download = page.waitForEvent("download");
    await button(page, "Save backup file").click();
    const newer = await (await download).path();
    await expect(page.locator("#message")).toContainText("Now check that it opens");
    await page.close();
    page = await openExtensionPage(context, extensionId, "protect.html#keys");
    await chooseFile(page, newer, "another file password");
    await button(page, "Check the file").click();
    await expect(page.locator("#message")).toContainText("has your new keys");
    // The new file can't allow its own keys: the one from before does.
    await chooseFile(page, newer, "another file password", "old-file");
    await button(page, `Change keys for ${cost} XIAN`).click();
    await expect(page.locator("#message")).toContainText("before");
    await chooseFile(page, file, FILE_PASSWORD, "old-file");
    await button(page, `Change keys for ${cost} XIAN`).click();
    await expect(heading(page)).toHaveText("Your account has its new keys", { timeout: 30_000 });
    await send(popup);
  } finally {
    await cleanupExtension(context, userDataDir);
  }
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
    await expect(heading(page)).toHaveText(/Your account (gets|has) its new keys/);
    await restart();
    // A page that sees the change still pending shows the success screen when
    // it lands. Reopen after confirmation to check the persisted account view.
    await expect(heading(page)).toHaveText(/^(Your account has its new keys|This account has other keys)$/, { timeout: 30_000 });
    await restart();
    await expect(heading(page)).toHaveText("This account has other keys", { timeout: 30_000 });
    await send(popup);

    second = await restore(phrase, rpcUrl);
    await expect(second.popup.locator(".empty")).toContainText("The keys of this account were changed");
    const notice = second.context.waitForEvent("page");
    await second.popup.getByRole("link", { name: "Open the backup file" }).click();
    const other = await notice;
    await chooseFile(other, file, "not the password");
    await button(other, "Open the file").click();
    await expect(other.locator("#message")).toContainText("That password is not right.");
    await chooseFile(other, file, FILE_PASSWORD);
    await button(other, "Open the file").click();
    await expect(other.locator("#message")).toContainText("has the keys of this account");
    expect((await sendRuntimeMessage<{ publicKey: string }>(second.popup, { type: "wallet_get_popup_state" })).publicKey).toBe(address);
    await send(second.popup);
    await openInNewWallet(file, address, rpcUrl, cost);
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
    expect(node.broadcastTransactions.map(({ payload }) => payload.function)).toEqual(["rotate", "transfer", "transfer", "rotate", "transfer"]);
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
  expect(await new XianClient({ rpcUrl: rpcUrl! }).getState("_accounts", "records", [address])).toMatchObject({ epoch: 2 });
});
