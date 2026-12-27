import { expect, test, type Page } from "@playwright/test";
import { XianAccount } from "@xian-tech/client";

import { cleanupExtension, createWalletInPopup, launchExtension, openExtensionPage, sendRuntimeMessage, startMockRpcServer } from "./helpers";

const PASSWORD = "correct horse battery";
const addressOnPage = async (popup: Page): Promise<string> => {
  await popup.locator("[data-show-receive]").click();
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
