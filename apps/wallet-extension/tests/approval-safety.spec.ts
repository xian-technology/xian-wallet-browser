import { expect, test, type Page } from "@playwright/test";

import {
  cleanupExtension,
  createWalletInPopup,
  launchExtension,
  openExtensionPage,
  sendRuntimeMessage,
  startDappServer,
  startMockRpcServer,
  waitForInjectedProvider
} from "./helpers";

type ApproveLog = { shown: number; enabled: number };

/** Record in the page when an approve button appears and when it can be clicked. */
function recordApproveButton(): void {
  const log: Partial<ApproveLog> = {};
  (window as unknown as { approveLog: Partial<ApproveLog> }).approveLog = log;
  new MutationObserver(() => {
    const button = document.querySelector<HTMLButtonElement>("[data-approve]");
    if (!button) return;
    log.shown ??= performance.now();
    if (!button.disabled) log.enabled ??= performance.now();
  }).observe(document, { attributes: true, childList: true, subtree: true });
}

async function approveDelay(page: Page): Promise<number> {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { approveLog: ApproveLog }).approveLog.enabled))
    .toBeGreaterThan(0);
  return page.evaluate(() => {
    const { shown, enabled } = (window as unknown as { approveLog: ApproveLog }).approveLog;
    return enabled - shown;
  });
}

for (const shellMode of ["popup", "sidePanel"] as const) {
  test(`an approval in ${shellMode} mode cannot be approved right after it appears`, async () => {
    const dapp = await startDappServer(), node = await startMockRpcServer();
    const { context, extensionId, userDataDir } = await launchExtension();
    try {
      await context.addInitScript(recordApproveButton);
      const popup = await openExtensionPage(context, extensionId, "popup.html");
      await createWalletInPopup(popup, "correct horse battery", node);
      await sendRuntimeMessage(popup, { type: "wallet_set_shell_mode", shellMode });
      const page = await context.newPage();
      await page.goto(dapp.url);
      await waitForInjectedProvider(page);

      const approvalWindow = shellMode === "popup" ? context.waitForEvent("page") : null;
      await page.evaluate(() => {
        void (window as unknown as {
          xian: { provider: { request(input: unknown): Promise<unknown> } };
        }).xian.provider.request({ method: "xian_requestAccounts" });
      });
      const surface = approvalWindow ? await approvalWindow : popup;
      const delay = await approveDelay(surface);
      expect(delay).toBeGreaterThanOrEqual(490);
      expect(delay).toBeLessThan(3_000);
    } finally {
      await cleanupExtension(context, userDataDir);
      await dapp.close();
      await node.close();
    }
  });
}

test("a new wallet needs a confirmed password of at least 12 characters", async () => {
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await popup.getByRole("button", { name: "Create wallet" }).click();
    const submit = async (password: string, confirmation: string) => {
      await popup.getByLabel("Password", { exact: true }).fill(password);
      await popup.getByLabel("Repeat it").fill(confirmation);
      await popup.getByRole("button", { name: "Create wallet" }).click();
    };
    await submit("correct horse battery", "correct horse bettery");
    await expect(popup.getByText("The passwords do not match.")).toBeVisible();
    await submit("12345678901", "12345678901");
    await expect(popup.getByText("needs at least 12 characters")).toBeVisible();
    await popup.getByRole("button", { name: "Back", exact: true }).click();
    await popup.getByRole("button", { name: "I already have a wallet" }).click();
    await popup.getByRole("button", { name: /Backup file/ }).click();
    await expect(popup.getByLabel("Backup password")).toBeVisible();
    await expect(popup.getByLabel("Repeat it")).toHaveCount(0);
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});
