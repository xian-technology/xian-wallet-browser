import { expect, test } from "@playwright/test";
import {
  cleanupExtension, createWalletInPopup, launchExtension, openExtensionPage, sendRuntimeMessage, startMockRpcServer
} from "./helpers";

test("activity distinguishes a missing index from an empty account and displays UTF-8 data", async () => {
  const node = await startMockRpcServer();
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, { type: "wallet_update_settings", networkName: "Local", expectedChainId: node.chainId, rpcUrl: node.url, dashboardUrl: node.url });
    const encoded = (data: unknown) => ({ code: 0, value: Buffer.from(JSON.stringify(data)).toString("base64") });
    let response: object = { code: 1, log: "BDS not ready", value: "AA==" };
    await popup.route(/txs_by_sender/, route => route.fulfill({ json: { result: { response } } }));
    await popup.reload();
    await popup.locator("[data-tab=activity]").click();
    await expect(popup.getByText("Activity could not be loaded")).toBeVisible({ timeout: 4000 });
    response = encoded([]);
    await popup.reload();
    await popup.locator("[data-tab=activity]").click();
    await expect(popup.getByText("Nothing here yet")).toBeVisible();
    response = encoded({
      items: [{ tx_hash: "ABC", sender: "alice", contract: "con_demo", function: "call", success: false, result: "Dépôt refusé" }]
    });
    await popup.reload();
    await popup.locator("[data-tab=activity]").click();
    await popup.locator("[data-select-tx=ABC]").click();
    await expect(popup.getByText("Dépôt refusé")).toBeVisible();
  } finally {
    await cleanupExtension(context, userDataDir);
    await node.close();
  }
});
