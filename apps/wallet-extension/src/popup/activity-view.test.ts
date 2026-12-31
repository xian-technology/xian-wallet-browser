import { describe, expect, it } from "vitest";

import { indexedActivityRows } from "./activity";
import { activityDay, activitySubtitle, renderActivityList, renderTxDetail } from "./activity-view";
import { formatTxArgValue, type ActivityTx } from "./tx-classify";

const bob = "b0".repeat(32);
const tx = (change: Partial<ActivityTx> = {}): ActivityTx => ({
  tx_hash: "A1".repeat(32),
  contract: "currency",
  function: "transfer",
  sender: "aa".repeat(32),
  success: true,
  block_height: 12,
  created_at: "2026-12-23T09:30:00Z",
  payload: { kwargs: { to: bob, amount: { __fixed__: "5" } } },
  ...change
});
const now = new Date(2026, 11, 23, 12).getTime();
const at = (day: number, hour = 9) => new Date(2026, 11, day, hour).toISOString();

describe("activityDay", () => {
  it("names the days people talk about, and dates the others", () => {
    expect(activityDay(tx({ created_at: at(23) }), now)).toBe("Today");
    expect(activityDay(tx({ created_at: at(22, 23) }), now)).toBe("Yesterday");
    expect(activityDay(tx({ created_at: at(3) }), now)).toContain("3");
    expect(activityDay(tx({ created_at: null }), now)).toBe("Earlier");
  });
});

describe("activitySubtitle", () => {
  it("keeps all 30 decimal places in the transfer summary and receipt", () => {
    const amount = "0.000000000000000000000000000001";
    const payment = tx({ payload: { kwargs: { to: bob, amount: { __fixed__: amount } } } });
    expect(activitySubtitle(payment)).toContain(amount);
    expect(renderTxDetail(payment, undefined)).toContain(amount);
  });

  it("says how much went where", () => {
    expect(activitySubtitle(tx())).toMatch(/^5 XIAN to b0b0b0/);
    expect(activitySubtitle(tx({ function: "approve" }))).toMatch(/^5 XIAN for b0b0b0/);
    expect(activitySubtitle(tx({ payload: { kwargs: { amount: 5 } } }))).toBe("5 XIAN");
  });

  it("names the pair of a pool, the input of a swap, and the token created", () => {
    const dex = (fn: string, kwargs: Record<string, unknown>) => tx({ contract: "con_dex", function: fn, payload: { kwargs } });
    expect(activitySubtitle(dex("addLiquidity", { tokenA: "currency", tokenB: "con_x" }))).toBe("XIAN / con_x");
    expect(activitySubtitle(dex("swapExactTokensForTokens", { amountIn: 3, src: "currency", path: [1] }))).toBe("3 XIAN");
    expect(activitySubtitle(tx({ contract: "token_factory", function: "create_token", payload: { kwargs: { token_symbol: "NEW" } } }))).toBe("NEW");
  });

  it("falls back to the call itself", () => {
    expect(activitySubtitle(tx({ contract: "con_x", function: "vote", payload: null }))).toBe("con_x.vote");
  });
});

describe("renderActivityList", () => {
  it("groups by day and marks what failed or still waits", () => {
    const html = renderActivityList(
      [
        tx({ tx_hash: "1", created_at: at(23), local: true, block_height: null, local_status: "pending" }),
        tx({ tx_hash: "2", created_at: at(23), success: false }),
        tx({ tx_hash: "3", created_at: at(22) })
      ],
      now
    );
    expect(html.match(/class="group-title"/g)).toHaveLength(2);
    expect(html.indexOf("Today")).toBeLessThan(html.indexOf("Yesterday"));
    expect(html).toContain("Pending");
    expect(html).toContain("Failed");
    expect(html).not.toContain("Success");
  });
});

describe("formatTxArgValue", () => {
  it("shows a number beyond JavaScript's own as its digits, and marks it inside a list", () => {
    expect(formatTxArgValue({ __big_int__: "90071992547409931" })).toBe("90071992547409931");
    expect(formatTxArgValue({ __fixed__: "1.5" })).toBe("1.5");
    expect([null, undefined, true].map(formatTxArgValue)).toEqual(["—", "—", "true"]);
    expect(formatTxArgValue([{ __big_int__: "90071992547409931" }, "5n"])).toBe('[{"__big_int__":"90071992547409931"},"5n"]');
    expect(formatTxArgValue({ __big_int__: true })).toBe('{"__big_int__":true}');
    expect(formatTxArgValue({ to: "bob", limit: 90071992547409931n })).toBe('{"to":"bob","limit":{"__big_int__":"90071992547409931"}}');
  });
});

describe("renderTxDetail", () => {
  it("keeps an older local entry visible without linking it to the current explorer", () => {
    const older = tx({ chainUnknown: true, local: true });
    expect(renderActivityList([older])).toContain("Chain unknown");
    const html = renderTxDetail(older, "http://127.0.0.1:8080");
    expect(html).toContain("no saved chain ID");
    expect(html).not.toContain("href=");
  });

  it("links addresses and the hash to the explorer when there is one", () => {
    const html = renderTxDetail(tx(), "http://127.0.0.1:8080/");
    expect(html).toContain(`href="http://127.0.0.1:8080/explorer/tx/${"A1".repeat(32)}"`);
    expect(html).toContain(`href="http://127.0.0.1:8080/explorer/address/${bob}"`);
    expect(renderTxDetail(tx(), undefined)).not.toContain("href=");
  });

  it("shows arguments the summary leaves out, escaped", () => {
    const html = renderTxDetail(tx({ payload: { kwargs: { to: bob, amount: 5, memo: "<b>hi</b>" } } }), undefined);
    expect(html).toContain("Other arguments");
    expect(html).toContain("&lt;b&gt;hi&lt;/b&gt;");
    expect(renderTxDetail(tx(), undefined)).not.toContain("Other arguments");
  });

  it("tells a contract's moments in the UTC they are entered in", () => {
    const at = (deadline: unknown) => renderTxDetail(tx({ function: "post", payload: { kwargs: { deadline } } }), undefined);
    expect(at({ __time__: [2026, 12, 23, 6, 23, 59, 735000] })).toContain("2026-12-23 06:23:59 UTC");
    expect(at({ __time__: "soon" })).toContain("soon");
  });

  it("explains a failure, without repeating a private pool's result", () => {
    expect(renderTxDetail(tx({ success: false, result: "AssertionError" }), undefined)).toContain("AssertionError");
    const pool = tx({ contract: "con_native_shielded_pool", function: "pay", success: false, result: "secret detail" });
    expect(renderTxDetail(pool, undefined)).toContain("private pool transaction failed");
    expect(renderTxDetail(pool, undefined)).not.toContain("secret detail");
  });

  it("only shows public facts on indexed private approvals and failed payments", () => {
    const pool = "con_native_shielded_pool";
    const rows = indexedActivityRows([
      tx({
        function: "approve", success: false, result: "sensitive message",
        payload: JSON.stringify({ kwargs: { to: pool, amount: 12, extra: "sensitive memo" } })
      }),
      tx({
        contract: pool, function: "pay", success: false, result: "sensitive failure",
        payload: { kwargs: { record: "sensitive record", extra: "sensitive data" } }
      })
    ]);
    const allowance = renderTxDetail(rows[0]!, undefined);
    const payment = renderTxDetail(rows[1]!, undefined);
    expect(allowance).toContain("12 XIAN");
    expect(payment).toContain("private pool transaction failed");
    expect(allowance + payment).not.toContain("sensitive");
  });

  it("covers every kind of transaction", () => {
    const rows = (contract: string, fn: string, kwargs: Record<string, unknown>) =>
      renderTxDetail(tx({ contract, function: fn, payload: { kwargs } }), undefined);
    expect(rows("con_dex", "swapExactTokensForTokens", { amountIn: 3, amountOutMin: 2, src: "currency", path: [1, 7], to: bob })).toContain("Pool 1 → Pool 7");
    expect(rows("con_dex", "addLiquidity", { tokenA: "a", tokenB: "b", amountADesired: 1, amountBDesired: 2 })).toContain("a / b");
    expect(rows("con_dex", "removeLiquidity", { tokenA: "a", tokenB: "b", liquidity: 7 })).toContain("Liquidity");
    expect(rows("token_factory", "create_token", { token_name: "New", token_symbol: "NEW", token_contract: "con_new", initial_supply: 9 })).toContain("con_new");
    expect(rows("currency", "transfer_from", { amount: 1, to: bob, main_account: "cc".repeat(32) })).toContain("On behalf of");
    expect(rows("currency", "approve", { amount: 1, to: bob })).toContain("Spender");
  });
});
