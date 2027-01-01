import { expect, vi } from "vitest";
import { TransportError, publicKeyFromPrivateKey, type XianSignedTransaction } from "@xian-tech/client";
import {
  WalletController,
  type StoredUnlockedSession, type StoredWalletState, type WalletBackup, type WalletControllerStore, type WalletNetworkClient
} from "../src/index";

export const KEY = "11".repeat(32), ADDRESS = publicKeyFromPrivateKey(KEY);
export const PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";
export const PASSWORD = "wallet-password", FILE_PASSWORD = "password of the file";

/** A strict network with a list of old addresses, and the browser storage of one wallet. */
export class World {
  /** The chain that the node at the usual address serves. */
  chain = "xian-local-1";
  /** A second network, without strict accounts. */
  static readonly OLD_NODE = "http://127.0.0.1:9999";
  down = false;
  /** The node of the second network answers once this is through. */
  answers = Promise.resolve();
  events: Array<[string, unknown[]]> = [];
  policy: unknown = { version: 2, transition_chi: 4096, enrollment_open: true };
  listed = new Set([ADDRESS]);
  records = new Map<string, unknown>();
  balances = new Map([[ADDRESS, "100"]]);
  receipts = new Map<string, { success: boolean; message?: unknown }>();
  sent: XianSignedTransaction[] = [];
  answer: () => object = () => ({ submitted: true, admission: "accepted", finalized: false });
  asked: string[] = [];
  state: StoredWalletState | null = null;
  session: StoredUnlockedSession | null = null;
  requests = new Map<string, unknown>();
  approvals = new Map<string, unknown>();
  upgradeNeeded = vi.fn();

  clientOf(rpcUrl: string): WalletNetworkClient {
    const chainId = async () => {
      if (rpcUrl === World.OLD_NODE) await this.answers;
      if (this.down) throw new TransportError("offline");
      return rpcUrl === World.OLD_NODE ? "old-test" : this.chain;
    };
    return {
      getChainId: chainId,
      getState: async (contract, variable, [key = ""] = []) => {
        if (await chainId() === "old-test") return null;
        this.asked.push(`${contract}.${variable}`);
        switch (`${contract}.${variable}`) {
          case "_accounts.policy": return this.policy;
          case "_accounts.legacy": return this.listed.has(key) ? true : null;
          case "_accounts.records": return this.records.get(key) ?? null;
          case "currency.balances": return this.balances.has(key) ? { __fixed__: this.balances.get(key) } : null;
          case "chi_cost.S": return 500;
          default: return null;
        }
      },
      getTx: async (hash) => {
        const receipt = this.receipts.get(hash);
        if (!receipt) throw new Error("not found");
        return receipt as never;
      },
      buildTx: async (request) => ({ payload: { chain_id: await chainId(), contract: request.contract, function: request.function, kwargs: request.kwargs, nonce: 0, sender: request.sender, chi_supplied: 100 } }),
      estimateChi: async () => ({ estimated: 50 }),
      broadcastTx: async (tx) => { this.sent.push(tx); return this.answer() as never; },
      getBalance: async () => "100",
      getTokenBalances: async () => ({ available: true, address: "", items: [], total: 0, limit: 0, offset: 0 }),
      getContractMethods: async () => []
    } as unknown as WalletNetworkClient;
  }

  /** The wallet as after a restart of its background worker. */
  get wallet(): WalletController {
    const store = {
      loadState: async () => structuredClone(this.state),
      saveState: async (next: StoredWalletState) => { this.state = structuredClone(next); },
      clearState: async () => { this.state = null; },
      loadUnlockedSession: async () => this.session,
      saveUnlockedSession: async (next: StoredUnlockedSession) => { this.session = next; },
      clearUnlockedSession: async () => { this.session = null; },
      reserveSendNonce: async () => true, releaseSendNonce: async () => {},
      loadRequestState: async (id: string) => this.requests.get(id) ?? null,
      saveRequestState: async (next: { requestId: string }) => { this.requests.set(next.requestId, next); },
      deleteRequestState: async (id: string) => { this.requests.delete(id); },
      listRequestStates: async () => [...this.requests.values()],
      loadApprovalState: async (id: string) => this.approvals.get(id) ?? null,
      saveApprovalState: async (next: { id: string }) => { this.approvals.set(next.id, next); },
      deleteApprovalState: async (id: string) => { this.approvals.delete(id); },
      listApprovalStates: async () => [...this.approvals.values()]
    } as unknown as WalletControllerStore;
    return new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" }, version: "test",
      store, createClient: ({ rpcUrl }) => this.clientOf(rpcUrl), onUpgradeNeeded: this.upgradeNeeded,
      onProviderEvent: async (event, args) => { this.events.push([event, args]); }
    });
  }
  commit(tx = this.sent.at(-1)!): void { this.records.set(tx.payload.sender, structuredClone(tx.payload.kwargs.record)); }
  /** Up to the opened backup file. */
  async saveBackup(): Promise<WalletBackup> {
    const file = await this.wallet.saveUpgradeBackup(FILE_PASSWORD);
    expect(await this.wallet.confirmUpgradeBackup(file, FILE_PASSWORD)).toMatchObject({ state: "open", keys: "saved" });
    return file;
  }
}
