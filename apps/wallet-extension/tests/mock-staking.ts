import type { XianSignedTransaction } from "@xian-tech/client";

export const BERLIN = "b".repeat(64);
export const PARIS = "c".repeat(64);
const DAY = 86_400_000;
const fixed = (value: number) => ({ __fixed__: String(value) });

interface Entry { id: number; validator: string; amount: number; free: number | null }

/** A network with two validators and one delegator, for the mock RPC server. */
export function mockStaking() {
  const stakes = new Map<string, number>();
  const rewards = new Map<string, number>();
  const entries: Entry[] = [];
  let approved = 0;
  let count = 0;
  const validator = (account: string, moniker: string, change: object = {}) => ({
    account, moniker, status: "active", active: true, jailed: false, meets_min_bonds: true, commission_bps: 500, pending_slash_count: 0,
    self_bond: 600_000, locked_bonus: 0, locked_bonus_until: null, total_bond: fixed(600_000 + (stakes.get(account) ?? 0)),
    total_shares: fixed(stakes.get(account) ?? 0), total_delegated: fixed(stakes.get(account) ?? 0), ...change
  });
  const answers: Record<string, (kwargs: any) => unknown> = {
    get_policy_config: () => ({ unbonding_period_days: 14, min_self_bond: 100_000, min_total_bond: 500_000, selection_mode: "manual" }),
    get_validators_page: () => ({
      next_cursor: null,
      validators: [validator(BERLIN, "Berlin"), validator(PARIS, "Paris <b>jail</b>", { jailed: true, active: false })]
    }),
    get_delegation: ({ delegator, validator: account }) =>
      ({ amount: fixed(stakes.get(account) ?? 0), shares: 1, pending_rewards: fixed(rewards.get(account) ?? 0), reward_key: delegator }),
    get_pending_unbond_page: () => ({
      next_cursor: null,
      unbonds: entries.map(({ id, validator: account, amount, free }) => ({
        unbond_id: id, validator: account, amount: fixed(amount), kind: "delegation", unbonding_period_days: 14,
        unlock_at: free === null ? null : new Date(free).toISOString().replace("T", " ").replace("Z", "")
      }))
    })
  };
  const effects: Record<string, (kwargs: any) => void> = {
    approve: ({ amount }) => { approved = Number(amount.__fixed__); },
    delegate: ({ validator: account, amount }) => {
      const value = Number(amount.__fixed__);
      stakes.set(account, (stakes.get(account) ?? 0) + value);
      approved -= value;
      rewards.set(account, 0);
    },
    undelegate: ({ validator: account, amount }) => {
      const value = Number(amount.__fixed__);
      stakes.set(account, (stakes.get(account) ?? 0) - value);
      rewards.set(account, 0);
      const entry: Entry = { id: ++count, validator: account, amount: value, free: null };
      entries.push(entry);
      setTimeout(() => { entry.free = Date.now() + 14 * DAY; }, 1_000);
    },
    claim_rewards: ({ validator: account }) => { rewards.set(account, 0); },
    claim_unbond: ({ unbond_id }) => { entries.splice(entries.findIndex(({ id }) => id === unbond_id), 1); }
  };
  return {
    entries,
    stakes,
    earn: (account: string, amount: number) => { rewards.set(account, amount); },
    /** The answer of a contract call, or undefined for the usual estimate. */
    simulate: (call: { contract?: string; function?: string; kwargs: unknown }): unknown =>
      call.contract === "validators" ? answers[call.function ?? ""]?.(call.kwargs) : undefined,
    /** A stored value by the path of its key, or undefined for the usual answer. */
    state(key: string): string | undefined {
      if (key.startsWith("currency.approvals:")) return String(approved);
      const account = /^validators\.delegation_shares:[0-9a-f]+:([0-9a-f]+)$/.exec(key)?.[1];
      return account && stakes.has(account) ? String(stakes.get(account)) : undefined;
    },
    apply: ({ payload }: XianSignedTransaction): void => { effects[payload.function]?.(payload.kwargs); }
  };
}
