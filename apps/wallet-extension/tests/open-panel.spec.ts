import { expect, test } from "@playwright/test";
import { cleanupExtension, createWalletInPopup, launchExtension, openExtensionPage, sendRuntimeMessage, startMockRpcServer } from "./helpers";

test("a wallet that stays open shows what came in, also without a dashboard", async () => {
  const balances = { currency: "0" }, node = await startMockRpcServer({ balances });
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "isolated wallet test");
    await sendRuntimeMessage(popup, { type: "wallet_update_settings", networkName: "Mock", expectedChainId: node.chainId, rpcUrl: node.url, dashboardUrl: undefined });
    await popup.clock.install();
    await popup.reload();
    await popup.locator("[data-go-send]").click();
    const page = popup.locator("#app, body").first();
    await expect(page).toContainText(/Available: 0 XIAN/);
    await popup.locator("#simple-to").fill("ab".repeat(32));
    balances.currency = "25";
    await popup.clock.runFor(31_000);
    await expect(page).toContainText(/Available: 25 XIAN/);
    await expect(popup.locator("#simple-to")).toHaveValue("ab".repeat(32));

    // Nothing new, nothing drawn: a redraw could swallow a click.
    const field = await popup.locator("#simple-to").elementHandle();
    await popup.clock.runFor(31_000);
    await popup.waitForTimeout(500);
    expect(await field!.evaluate((element) => element.isConnected)).toBe(true);
  } finally {
    await cleanupExtension(context, userDataDir);
    await node.close();
  }
});
