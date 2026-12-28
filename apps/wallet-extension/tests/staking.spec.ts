import { expect, test, type Page } from "@playwright/test";

import { cleanupExtension, createWalletInPopup, launchExtension, openExtensionPage, openSettings, sendRuntimeMessage, startMockRpcServer } from "./helpers";
import { BERLIN, mockStaking } from "./mock-staking";

const DAY = 86_400_000;

async function open(options: Partial<Parameters<typeof startMockRpcServer>[0]> = {}) {
  const chain = mockStaking();
  const node = await startMockRpcServer({
    staking: chain, contractMethods: { validators: [{ name: "get_validators_page" }] }, chiRate: 500, chiEstimate: 3_000, balances: { currency: "1000" }, ...options
  });
  const extension = await launchExtension();
  const popup = await openExtensionPage(extension.context, extension.extensionId, "popup.html");
  await createWalletInPopup(popup, "isolated wallet test");
  await sendRuntimeMessage(popup, { type: "wallet_update_settings", networkName: "Mock", expectedChainId: node.chainId, rpcUrl: node.url, dashboardUrl: undefined });
  await popup.reload();
  return {
    chain, node, popup, ...extension,
    async close() {
      await cleanupExtension(extension.context, extension.userDataDir);
      await node.close();
    }
  };
}

const click = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).click();
const functions = (node: { broadcastTransactions: { payload: { function: string } }[] }) => node.broadcastTransactions.map(({ payload }) => payload.function);

test("stakes, collects, takes out, and is reminded to move it to the wallet", async () => {
  test.slow();
  const wallet = await open();
  const { popup, node, chain } = wallet;
  try {
    await openSettings(popup, "Staking");
    await expect(popup.locator(".empty")).toContainText("Nothing staked yet");
    await click(popup, "Stake XIAN");
    await expect(popup.getByRole("button", { name: "Paris <b>jail</b>" })).toBeDisabled();
    await click(popup, /^Berlin/);
    await click(popup, /^Stake here/);
    await expect(popup.locator("#stake-form")).toContainText("You can stake up to 971 XIAN");
    await popup.locator("#stake-amount").pressSequentially("100,5");
    await expect(popup.locator("#stake-amount")).toHaveValue("100.5");
    await click(popup, "Next");
    await expect(popup.locator(".facts")).toContainText("takes 14 days");
    expect(functions(node)).toEqual([]);
    await click(popup, "Allow this amount");
    await expect(popup.locator(".page")).toContainText("Step 2 of 2");
    await click(popup, /^Stake$/);
    await expect(popup.locator(".page")).toContainText(/Staked\s+100\.5 XIAN/);
    expect(functions(node)).toEqual(["approve", "delegate"]);

    chain.earn(BERLIN, 7);
    await popup.reload();
    await openSettings(popup, "Staking");
    await click(popup, /^Berlin/);
    await click(popup, /^Collect rewards/);
    await expect(popup.locator(".statement")).toContainText("7 XIAN");
    await click(popup, "Collect rewards");
    await expect(popup.locator(".flash-toast")).toContainText("Rewards collected.");

    await click(popup, /^Berlin/);
    await click(popup, /^Take out/);
    await click(popup, "Take out everything");
    await expect(popup.locator(".facts")).toContainText("free in 14 days");
    await click(popup, /^Take out$/);
    await expect(popup.locator(".page")).toContainText("the date comes with the next block");
    await expect(popup.locator(".page")).toContainText(/Free on .*20/);
    await expect(popup.getByRole("button", { name: /Move to wallet/ })).toHaveCount(0);
    expect(functions(node)).toEqual(["approve", "delegate", "claim_rewards", "undelegate"]);

    // Two weeks later.
    chain.entries[0]!.free = Date.now() - DAY;
    await popup.reload();
    await click(popup, /100\.5 XIAN are free/);
    await click(popup, /Move to wallet/);
    await expect(popup.locator(".statement")).toContainText("100.5 XIAN");
    await click(popup, "Move to wallet");
    await expect(popup.locator(".empty")).toContainText("Nothing staked yet");
    expect(functions(node).at(-1)).toBe("claim_unbond");
    await popup.reload();
    await expect(popup.locator("[data-go-send]")).toBeVisible();
    await expect(popup.getByRole("button", { name: /XIAN are free/ })).toHaveCount(0);
  } finally {
    await wallet.close();
  }
});

test("goes on to the second step while the balances are read again", async () => {
  const wallet = await open({ balanceDelayMs: 2_000 });
  const { popup, node } = wallet;
  try {
    await openSettings(popup, "Staking");
    await click(popup, "Stake XIAN");
    await click(popup, /^Berlin/);
    await click(popup, /^Stake here/);
    await expect(popup.locator("#stake-form")).toContainText("You can stake up to 971 XIAN");
    await popup.locator("#stake-amount").fill("100");
    await click(popup, "Next");
    await click(popup, "Allow this amount");
    await expect(popup.locator(".page")).toContainText("Step 2 of 2");
    expect(functions(node)).toEqual(["approve"]);
  } finally {
    await wallet.close();
  }
});

test("a popup that closes while it sends does not send twice", async () => {
  const wallet = await open();
  const { popup, node, chain, context, extensionId } = wallet;
  try {
    chain.stakes.set(BERLIN, 50);
    await openSettings(popup, "Staking");
    await click(popup, /^Berlin/);
    await click(popup, /^Take out/);
    await popup.locator("#stake-amount").fill("20");
    await click(popup, "Next");
    await click(popup, /^Take out$/);
    await expect.poll(() => functions(node), { intervals: [20] }).toEqual(["undelegate"]);
    await popup.close();
    const again = await openExtensionPage(context, extensionId, "popup.html");
    await openSettings(again, "Staking");
    await expect(again.locator(".page")).toContainText("20 XIAN");
    await expect(again.locator(".page")).toContainText("On its way out");
    expect(functions(node)).toEqual(["undelegate"]);
  } finally {
    await wallet.close();
  }
});
