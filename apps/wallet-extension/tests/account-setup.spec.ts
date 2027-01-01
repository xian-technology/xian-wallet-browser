/**
 * Every way to an account, from the first page of the wallet to a payment. Only the network is a stand-in.
 * The phone wallet (src/__tests__/account-setup.test.tsx) and the command line wallet (tests/test_account_setup.py)
 * walk the same ways to the same addresses. Two longer ones have files of their own here: an old account to its new
 * keys (protect-account.spec.ts) and an account whose keys were changed (change-keys.spec.ts).
 */
import { writeFile } from "node:fs/promises";

import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { expect, test as base, type Page } from "@playwright/test";
import { createAccountMaster, exportAccountMaster, publicKeyFromPrivateKey, XianAccount } from "@xian-tech/client";

import { cleanupExtension, connect, launchExtension, openExtensionPage, openSettings, startMockRpcServer, stopBackground } from "./helpers";

/** The first addresses of these words in every Xian wallet: packages/client/tests/fixtures/account.json of xian-js has the same. */
const PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const FIRST = "e6bfc2f1d27cc4e016a23b4426244acc820eb670ba16f831d2d7a7c78addcb4d";
const SECOND = "417ce748ae0ce9d6e930c9bdda849ba4c2bcce7ff26ca569c8dd03c70d7d5f98";
const KEY = "11".repeat(32), KEY_ADDRESS = publicKeyFromPrivateKey(KEY);
const PASSWORD = "wallet password", FILE_PASSWORD = "password of the file";

/** `holders`: who has XIAN there. Without them, everybody has. */
type Node = Awaited<ReturnType<typeof startMockRpcServer>> & { holders?: string[] };

/** A browser with the wallet in it, on its first page. */
class Wallet {
  constructor(readonly page: Page, private readonly browser: Awaited<ReturnType<typeof launchExtension>>) {}

  press = (name: string | RegExp) => this.page.getByRole("button", { name, exact: typeof name === "string" }).click();
  says = (text: string | RegExp) => expect(this.page.locator("body")).toContainText(text);
  type = (field: string, text: string) => this.page.locator(field).fill(text);

  async newPassword(password = PASSWORD, repeated = password) {
    await this.type("#setup-password", password);
    await this.type("#setup-confirm", repeated);
  }

  async create(): Promise<string> {
    await this.press("Create wallet");
    await this.newPassword();
    await this.press("Create wallet");
    await this.press("Show the words");
    const words = await this.words();
    await this.press("I saved it");
    return XianAccount.fromPhrase(words, 0).address;
  }

  async words(): Promise<string> {
    await expect(this.page.locator(".recovery-phrase li")).toHaveCount(12);
    return (await this.page.locator(".recovery-phrase li").allInnerTexts()).map((line) => line.match(/[a-z]+/)![0]).join(" ");
  }

  async open(way: string) {
    await this.press("I already have a wallet");
    await this.press(new RegExp(`^${way}`));
  }

  async restorePhrase(words = PHRASE) {
    await this.open("Recovery phrase");
    await this.type("#setup-mnemonic", words);
    await this.newPassword();
    await this.press("Import recovery phrase");
  }

  async importKey(key = KEY) {
    await this.open("Private key");
    await this.type("#setup-private-key", key);
    await this.newPassword();
    await this.press("Import private key");
  }

  /** The page that opens beside the wallet for the file of one account. */
  async openFile(link: string, file: string) {
    const opened = this.browser.context.waitForEvent("page");
    await this.page.getByRole("link", { name: link }).click();
    const page = await opened;
    await page.locator("#file").setInputFiles(file);
    await page.locator("#file-password").fill(FILE_PASSWORD);
    await page.getByRole("button", { name: "Open the account" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your account is here");
    await page.close();
  }

  /** What every way has to end with: the account is there after a restart, its password opens it, and it pays. */
  async works(address: string, node: Node, password = PASSWORD) {
    node.holders?.push(address);
    const before = node.broadcastTransactions.length;
    // A restart before this would cut off what the last button started.
    await expect(this.page.getByRole("button", { name: "Lock wallet", exact: true })).toBeVisible({ timeout: 15_000 });
    await stopBackground(this.browser.context, this.page);
    await this.page.reload();
    await this.press("Lock wallet");
    await this.type("#unlock-password", password);
    await this.press("Unlock");
    await this.page.locator("[data-go-send]").click();
    await this.type("#simple-to", "ab".repeat(32));
    await this.type("#simple-amount", "1");
    await this.press("Review");
    await this.press("Send transaction");
    await expect(this.page.locator(".flash-toast")).toContainText("Transaction finalized.");
    expect(node.broadcastTransactions).toHaveLength(before + 1);
    expect(node.broadcastTransactions.at(-1)!.payload).toMatchObject({ sender: address, contract: "currency", function: "transfer" });
  }

  close = () => cleanupExtension(this.browser.context, this.browser.userDataDir);
}

async function newWallet() {
  const browser = await launchExtension();
  return new Wallet(await openExtensionPage(browser.context, browser.extensionId, "popup.html"), browser);
}

/** An account that only its file brings back. */
const master = createAccountMaster("strict-test", undefined, 0, "77".repeat(32), 2, 3);
const strict = {
  accountRegistry: "strict", chainId: "strict-test", chiRate: 500, balances: { currency: "100" }, chiEstimate: 50, nextNonce: 0,
  accountRecords: { [master.sender]: master.record }
} as const;

base.use({ actionTimeout: 15_000 });
const test = base.extend<{ wallet: Wallet; node: Node; file: string }>({
  wallet: async ({}, use) => {
    const wallet = await newWallet();
    await use(wallet);
    await wallet.close();
  },
  node: async ({}, use) => {
    const holders: string[] = [], node = await startMockRpcServer({ ...strict, holders });
    await use({ ...node, holders });
    await node.close();
  },
  file: async ({}, use, info) => {
    const file = info.outputPath("account.json");
    await writeFile(file, await exportAccountMaster(master, FILE_PASSWORD));
    await use(file);
  }
});

test("a new wallet has the account of the words it shows", async ({ wallet, node }) => {
  const address = await wallet.create();
  await connect(wallet.page, node);
  await wallet.works(address, node);
  await expect(wallet.page.getByRole("button", { name: "Save your recovery phrase" })).toHaveCount(0);
});

for (const [name, words] of [
  ["12 words with capitals, spaces and lines", `  ${PHRASE.toUpperCase().replaceAll(" ", " \n ")} `],
  ["24 words", generateMnemonic(wordlist, 256)]
] as const) {
  test(`a wallet comes back from ${name}`, async ({ wallet, node }) => {
    await wallet.restorePhrase(words);
    await connect(wallet.page, node);
    const address = XianAccount.fromPhrase(words.trim().toLowerCase().split(/\s+/).join(" "), 0).address;
    if (name.startsWith("12")) expect(address).toBe(FIRST);
    await wallet.works(address, node);
  });
}

test("a private key brings its account back on a network that takes one", async ({ wallet }) => {
  const old = await startMockRpcServer({ chainId: "old-test", chiRate: 500, balances: { currency: "100" }, chiEstimate: 50 });
  await wallet.importKey();
  await connect(wallet.page, old);
  await wallet.works(KEY_ADDRESS, old);
  await old.close();
});

test("a private key that is of no use here leads to an account that is", async ({ wallet, node }) => {
  await wallet.importKey();
  await connect(wallet.page, node);
  await wallet.says("No address on this network");
  await wallet.press("Add account");
  await wallet.press("Show the words");
  const address = XianAccount.fromPhrase(await wallet.words(), 0).address;
  await wallet.press("I saved it");
  await wallet.works(address, node);
});

test("a backup file brings every account back", async ({ wallet, node }, info) => {
  await wallet.restorePhrase();
  await connect(wallet.page, node);
  await wallet.page.locator("[data-toggle-account-menu]").click();
  await wallet.press("Add account");
  await expect(wallet.page.locator(".header-account")).toContainText("Account 2");
  await openSettings(wallet.page, "Encrypted backup");
  await wallet.type("#backup-password", FILE_PASSWORD);
  await wallet.type("#backup-confirm", FILE_PASSWORD);
  const download = wallet.page.waitForEvent("download");
  await wallet.press("Export backup");
  const file = info.outputPath("wallet.json");
  await (await download).saveAs(file);

  const other = await newWallet();
  await other.open("Backup file");
  await other.page.locator("#setup-backup-file").setInputFiles(file);
  await other.type("#setup-password", "not the password");
  await other.press("Import backup");
  await other.says("That password is not right.");
  await other.type("#setup-password", FILE_PASSWORD);
  await other.press("Import backup");
  await expect(other.page.locator(".header-account")).toContainText("Account 2");
  // The password of the file is the one of this wallet from now on.
  await other.works(SECOND, node, FILE_PASSWORD);
  await other.page.reload();
  await other.page.locator("[data-toggle-account-menu]").click();
  await other.says(FIRST.slice(0, 6));
  await other.close();
});

test("the file of one account leads to a wallet of its own first", async ({ wallet, node, file }) => {
  await wallet.open("Backup file");
  await wallet.page.locator("#setup-backup-file").setInputFiles(file);
  await wallet.says("Your file holds one account");
  await wallet.newPassword();
  await wallet.press("Create wallet");
  await wallet.press("Later");
  await connect(wallet.page, node);
  await wallet.openFile("Open your account file", file);
  await wallet.works(master.sender, node);
  await expect(wallet.page.getByRole("link", { name: "Open your account file" })).toHaveCount(0);
});

test("the file of one account joins the other accounts of a wallet", async ({ wallet, node, file }) => {
  await wallet.restorePhrase();
  await connect(wallet.page, node);
  await wallet.page.locator("[data-toggle-account-menu]").click();
  await wallet.openFile("Open an account from a file", file);
  await wallet.works(master.sender, node);
});

test("wrong words, keys and files are refused with the reason, and nothing is made of them", async ({ wallet }) => {
  await wallet.restorePhrase(PHRASE.replace("yellow", "legal"));
  await wallet.says("This is not a recovery phrase. Check every word and their order.");
  await wallet.page.reload();
  await wallet.importKey(KEY.slice(1));
  await wallet.says("A private key has 64 characters: 0-9 and a-f.");
  await wallet.page.reload();
  await wallet.open("Backup file");
  await wallet.type("#setup-backup-json", "{}");
  await wallet.type("#setup-password", FILE_PASSWORD);
  await wallet.press("Import backup");
  await wallet.says("Invalid backup JSON.");
  await wallet.page.reload();
  await expect(wallet.page.getByRole("button", { name: "I already have a wallet" })).toBeVisible();
});

test("a network is asked for while none answers, and a wrong address can be put right", async ({ wallet, node }) => {
  const address = await wallet.create();
  await wallet.says("Connect to a network");
  await wallet.type("#connect-rpc-url", "http://node.example");
  await wallet.press("Connect");
  await expect(wallet.page.locator("#connect-chain-id:invalid")).toBeVisible();
  await wallet.type("#connect-chain-id", node.chainId);
  await wallet.press("Connect");
  await wallet.says("This address starts with http://");
  await wallet.type("#connect-rpc-url", "https://127.0.0.1:1");
  await wallet.press("Connect");
  await wallet.says("No answer from this address. Check it and try again.");
  // The step waits, with what was typed, if the popup is closed.
  await wallet.page.reload();
  await expect(wallet.page.locator("#connect-rpc-url")).toHaveValue("https://127.0.0.1:1");
  await wallet.type("#connect-rpc-url", node.url);
  await wallet.press("Connect");
  await wallet.works(address, node);
});

test("a network can wait: the address is there without it", async ({ wallet }) => {
  const address = await wallet.create();
  await wallet.press("Later");
  await wallet.page.reload();
  await expect(wallet.page.getByText("Connect to a network")).toHaveCount(0);
  await wallet.press("Receive");
  await expect(wallet.page.locator(".address")).toHaveText(address);
});
