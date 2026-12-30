import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { cleanupExtension, createWalletInPopup, launchExtension, openExtensionPage, sendRuntimeMessage, startDappServer, startMockRpcServer, waitForApprovalPage } from "./helpers";

/** Connects a site by its message to the background and the user's yes. */
async function connect(context: BrowserContext, popup: Page, origin: string): Promise<void> {
  const pages = new Set(context.pages());
  const { approvalId } = await sendRuntimeMessage<{ approvalId: string }>(popup, {
    type: "provider_request", origin, requestId: `connect-${origin}`, request: { method: "xian_requestAccounts" }
  });
  const approval = await waitForApprovalPage(context, pages, approvalId);
  await sendRuntimeMessage(popup, { type: "approval_resolve", approvalId, approved: true });
  if (!approval.isClosed()) await approval.close();
}

test("shows the connected apps, opens one and ends connections", async () => {
  const node = await startMockRpcServer(), site = await startDappServer("<title>Swap</title><h1>The site</h1>");
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery", node);
    await popup.getByRole("button", { name: "Apps", exact: true }).click();
    await expect(popup.getByRole("heading", { name: "No apps on this network yet" })).toBeVisible();

    const others = ["a", "b", "c"].map((name) => `https://${name}.example`);
    for (const origin of [...others, new URL(site.url).origin]) await connect(context, popup, origin);

    // The page was open all the time, as beside a site: it shows them by itself.
    const manage = popup.getByRole("button", { name: /^Manage / });
    await expect(manage).toHaveCount(3);
    await popup.getByRole("button", { name: "Show all 4" }).click();
    await expect(manage).toHaveCount(4);

    // The newest is on top. Its sheet leads to the site and ends the connection.
    await manage.first().click();
    const sheet = popup.getByRole("dialog");
    await expect(sheet.getByText("You approve every request.")).toBeVisible();
    const opened = context.waitForEvent("page");
    await sheet.getByRole("link", { name: "Open" }).click();
    await expect((await opened).getByRole("heading", { name: "The site" })).toBeVisible();
    await popup.bringToFront();
    await sheet.getByRole("button", { name: "Disconnect" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(manage).toHaveCount(3);
    const message = popup.locator(".flash-toast");
    await expect(message).toContainText("Disconnected 127.0.0.1");
    await expect(message, "a message leaves by itself").toHaveCount(0, { timeout: 5_000 });

    await popup.getByRole("button", { name: "Disconnect all" }).click();
    await popup.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(manage).toHaveCount(3);
    await popup.getByRole("button", { name: "Disconnect all" }).click();
    await popup.getByRole("dialog").getByRole("button", { name: "Disconnect all" }).click();
    await expect(popup.getByRole("heading", { name: "No apps on this network yet" })).toBeVisible();
  } finally {
    await cleanupExtension(context, userDataDir);
    await Promise.all([node.close(), site.close()]);
  }
});
