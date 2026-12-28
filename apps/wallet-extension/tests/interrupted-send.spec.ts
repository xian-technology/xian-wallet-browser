import { expect, test } from "@playwright/test";
import { cleanupExtension, createWalletInPopup, launchExtension, openExtensionPage, sendRuntimeMessage, startMockRpcServer, stopBackground } from "./helpers";

test("a payment that went out while the browser ended the wallet is not offered for sending again", async () => {
  const options = { balances: { currency: "100" }, chiEstimate: 321, holdBroadcast: true };
  const node = await startMockRpcServer(options);
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "isolated wallet test");
    await sendRuntimeMessage(popup, { type: "wallet_update_settings", networkName: "Mock", expectedChainId: node.chainId, rpcUrl: node.url, dashboardUrl: undefined });
    await popup.reload();
    await popup.locator("[data-go-send]").click();
    await popup.locator("#simple-to").fill("ab".repeat(32));
    await popup.locator("#simple-amount").fill("1");
    await popup.getByRole("button", { name: "Review" }).click();
    await popup.getByRole("button", { name: "Send Transaction" }).click();
    await expect.poll(() => node.broadcastTransactions.length).toBe(1);
    await stopBackground(context, popup);

    await expect(popup.locator(".flash-toast")).toContainText("It may have gone through");
    await expect(popup.locator("[data-select-tx]")).toContainText("Pending");
    await expect(popup.getByRole("button", { name: "Send Transaction" })).toHaveCount(0);
    expect(node.broadcastTransactions).toHaveLength(1);
  } finally {
    await cleanupExtension(context, userDataDir);
    await node.close();
  }
});
