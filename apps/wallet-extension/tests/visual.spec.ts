import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import {
  cleanupExtension,
  closeApprovalPages,
  createWalletInPopup,
  launchExtension,
  openExtensionPage,
  sendRuntimeMessage,
  startMockRpcServer,
  waitForApprovalPage
} from "./helpers";

async function startApprovedRequest(
  context: BrowserContext,
  page: Page,
  message: {
    origin: string;
    requestId: string;
    request: Record<string, unknown>;
  }
): Promise<void> {
  const existingPages = new Set(context.pages());

  const start = await sendRuntimeMessage<{ status: string; approvalId?: string }>(page, {
    type: "provider_request",
    ...message
  });

  if (start.status !== "pending") {
    throw new Error(`expected pending approval request, received ${JSON.stringify(start)}`);
  }
  expect(start.approvalId).toBeTruthy();

  const approvalPage = await waitForApprovalPage(
    context,
    existingPages,
    start.approvalId
  );
  await sendRuntimeMessage(page, {
    type: "approval_resolve",
    approvalId: start.approvalId,
    approved: true
  });
  await approvalPage.waitForTimeout(150);
}

test("captures popup and approval visuals for the wallet extension", async ({}, testInfo) => {
  const node = await startMockRpcServer();
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");

    await expect(
      popup.getByRole("heading", { name: "Xian Wallet" })
    ).toBeVisible();
    await expect(
      popup.getByRole("button", { name: "Create wallet" })
    ).toBeVisible();
    await popup.screenshot({
      path: testInfo.outputPath("popup-setup.png"),
      fullPage: true
    });

    await createWalletInPopup(popup, "correct horse battery", node);
    await popup.screenshot({
      path: testInfo.outputPath("popup-security-created.png"),
      fullPage: true
    });

    await startApprovedRequest(context, popup, {
      origin: "https://swap.example",
      requestId: "visual-connect-1",
      request: {
        method: "xian_requestAccounts"
      }
    });

    await closeApprovalPages(context);
    await popup.waitForTimeout(500);

    const existingPages = new Set(context.pages());

    const providerStart = await sendRuntimeMessage<{
      status: string;
      approvalId?: string;
    }>(popup, {
      type: "provider_request",
      origin: "https://swap.example",
      requestId: "visual-send-call",
      request: {
        method: "xian_sendCall",
        params: [
          {
            intent: {
              contract: "currency",
              function: "transfer",
              kwargs: {
                to: "bob",
                amount: "5"
              },
              chi: 500
            }
          }
        ]
      }
    });

    if (providerStart.status !== "pending") {
      throw new Error(
        `expected pending send-call approval, received ${JSON.stringify(providerStart)}`
      );
    }
    if (!providerStart.approvalId) {
      throw new Error("expected send-call approval id");
    }

    const approvalPage = await waitForApprovalPage(
      context,
      existingPages,
      providerStart.approvalId
    );
    await expect(approvalPage.getByText("Send contract call")).toBeVisible();
    await approvalPage.screenshot({
      path: testInfo.outputPath("approval-send-call.png"),
      fullPage: true
    });

    await popup.reload();
    await expect(popup.getByText("Pending requests")).toBeVisible();
    await popup.screenshot({
      path: testInfo.outputPath("popup-overview.png"),
      fullPage: true
    });

    await popup.getByRole("button", { name: "Apps" }).click();
    await expect(popup.getByRole("heading", { name: "Apps", exact: true })).toBeVisible();
    await popup.screenshot({
      path: testInfo.outputPath("popup-apps.png"),
      fullPage: true
    });

    await popup.getByRole("button", { name: "Settings" }).click();
    await expect(
      popup.getByRole("heading", { name: "Settings" })
    ).toBeVisible();
    await popup.screenshot({
      path: testInfo.outputPath("popup-security.png"),
      fullPage: true
    });
    await popup.getByRole("button", { name: /^Networks/ }).click();
    const network = popup.locator("section").filter({ hasText: "Current network" });
    const values = network.locator(".s-row-val");
    await expect(values).toHaveCount(2);
    const left = await values.evaluateAll(items => items.map(item => {
      const text = document.createRange();
      text.selectNodeContents(item);
      return text.getBoundingClientRect().left;
    }));
    expect(left[0]).toBe(left[1]);
    await network.screenshot({ path: testInfo.outputPath("current-network.png") });
    await popup.getByRole("button", { name: "Edit Test network" }).click();
    await expect(popup.getByLabel("Chain ID", { exact: true })).toHaveValue(node.chainId);
    await closeApprovalPages(context, approvalPage);
  } finally {
    await cleanupExtension(context, userDataDir);
    await node.close();
  }
});
