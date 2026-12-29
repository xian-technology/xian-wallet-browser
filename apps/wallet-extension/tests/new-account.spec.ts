import { expect, test, type Page } from "@playwright/test";
import { XianAccount } from "@xian-tech/client";

import { cleanupExtension, createWalletInPopup, launchExtension, openExtensionPage, sendRuntimeMessage, startMockRpcServer } from "./helpers";

const PASSWORD = "correct horse battery";
const addressOnPage = async (popup: Page): Promise<string> => {
  await popup.getByRole("button", { name: "Receive", exact: true }).click();
  await expect(popup.getByText("Your Xian address")).toBeVisible();
  const { publicKey } = await sendRuntimeMessage<{ publicKey: string }>(popup, { type: "wallet_get_popup_state" });
  await expect(popup.locator("main")).toContainText(publicKey.slice(0, 4));
  await popup.reload();
  return publicKey;
};

test("a new wallet has its address on a strict network at once, and sends like any other", async () => {
  test.slow();
  const node = await startMockRpcServer({ accountRegistry: "strict", chainId: "strict-test", chiRate: 500, balances: { currency: "100" }, chiEstimate: 50, nextNonce: 0 });
  const old = await startMockRpcServer({ chainId: "old-test" });
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, PASSWORD, node);
    const mnemonic = await sendRuntimeMessage<string>(popup, { type: "wallet_reveal_mnemonic", password: PASSWORD });
    const address = XianAccount.fromPhrase(mnemonic, 0).address;
    expect(await addressOnPage(popup)).toBe(address);

    await popup.locator("[data-go-send]").click();
    await popup.locator("#simple-to").fill("ab".repeat(32));
    await popup.locator("#simple-amount").fill("1");
    await popup.getByRole("button", { name: "Review" }).click();
    await popup.getByRole("button", { name: "Send Transaction" }).click();
    await expect(popup.locator(".flash-toast")).toContainText("Transaction finalized.");
    expect(node.broadcastTransactions).toHaveLength(1);
    expect(node.broadcastTransactions[0]).toMatchObject({
      payload: { sender: address, contract: "currency", function: "transfer" },
      metadata: { tx_format: "xian_account_v2", auth: { scheme: "xian_account_opening_v1" } }
    });

    await popup.reload();
    await popup.locator("[data-toggle-account-menu]").click();
    await popup.locator("[data-add-account-prompt]").click();
    await expect(popup.locator(".header-account")).toContainText("Account 2");
    expect(await addressOnPage(popup)).toBe(XianAccount.fromPhrase(mnemonic, 1).address);

    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings", networkName: "Old network", expectedChainId: old.chainId, rpcUrl: old.url, dashboardUrl: old.url
    });
    await popup.reload();
    expect(await addressOnPage(popup)).not.toBe(XianAccount.fromPhrase(mnemonic, 1).address);
  } finally {
    await cleanupExtension(context, userDataDir);
    await node.close();
    await old.close();
  }
});

test("an address made without a network can be shared, gets paid and pays", async () => {
  test.slow();
  const network = { accountRegistry: "strict", chainId: "strict-test", chiRate: 500, chiEstimate: 50, nextNonce: 0 } as const;
  const gone = await startMockRpcServer(network);
  await gone.close();
  const { context, extensionId, userDataDir } = await launchExtension();
  let node: Awaited<ReturnType<typeof startMockRpcServer>> | undefined;
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, PASSWORD, { url: gone.url, chainId: gone.chainId, gone: true });
    const mnemonic = await sendRuntimeMessage<string>(popup, { type: "wallet_reveal_mnemonic", password: PASSWORD });
    const address = XianAccount.fromPhrase(mnemonic, 0).address;

    // The wallet looks for the network again and again. The page stays still meanwhile.
    await expect(popup.locator(".hero-balance.is-unknown")).toBeVisible();
    const heights = await popup.evaluate(async () => {
      const seen = new Set<number>(), look = () => seen.add(document.querySelector(".hero")!.getBoundingClientRect().height);
      const observer = new MutationObserver(look);
      observer.observe(document.body, { childList: true, subtree: true });
      look();
      document.querySelector<HTMLElement>("[data-refresh]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      observer.disconnect();
      return [...seen];
    });
    expect(heights).toHaveLength(1);

    // The clipboard belongs to the person at this computer, so only what goes there is checked.
    const copied: string[] = [];
    await popup.exposeFunction("copied", (text: string) => { copied.push(text); });
    await popup.evaluate(() => { navigator.clipboard.writeText = (window as unknown as { copied(text: string): Promise<void> }).copied; });
    await popup.locator("[data-copy-address]").click();
    await expect(popup.locator(".flash-toast")).toContainText("Address copied.");
    expect(copied).toEqual([address]);
    await popup.getByRole("button", { name: "Receive", exact: true }).click();
    await expect(popup.getByText("You can share it.")).toBeVisible();
    await expect(popup.locator(".address")).toHaveText(address);

    // Somebody paid it. The network hears of the account with its first transaction only.
    node = await startMockRpcServer({ ...network, balances: { currency: "100" }, port: Number(new URL(gone.url).port) });
    await popup.reload();
    await expect(popup.locator("[data-copy-address]")).toBeVisible();
    expect(await addressOnPage(popup)).toBe(address);
    await popup.locator("[data-go-send]").click();
    await popup.locator("#simple-to").fill("ab".repeat(32));
    await popup.locator("#simple-amount").fill("1");
    await popup.getByRole("button", { name: "Review" }).click();
    await popup.getByRole("button", { name: "Send Transaction" }).click();
    await expect(popup.locator(".flash-toast")).toContainText("Transaction finalized.");
    expect(node.broadcastTransactions[0]).toMatchObject({
      payload: { sender: address }, metadata: { auth: { scheme: "xian_account_opening_v1" } }
    });
  } finally {
    await cleanupExtension(context, userDataDir);
    await node?.close();
  }
});
