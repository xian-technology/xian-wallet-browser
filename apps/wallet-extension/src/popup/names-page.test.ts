import { nameCalls, type NameOffer } from "@xian-tech/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PopupRuntimeState } from "../shared/messages";
import { NamesPage, type NamesHost } from "./names-page";

const picture = { avatar: "xsc005:con_nft/1", title: "Snek", image: "data:image/png;base64,AA" };
const state = {
  unlocked: true,
  publicKey: "ab".repeat(32),
  activeNetworkId: "local",
  rpcUrl: "http://127.0.0.1:1",
  chainId: "xian-test",
  assetBalances: { currency: "100" }
} as unknown as PopupRuntimeState;

/** A registry that answers like the wallet's background. */
function network() {
  const chain = {
    offer: { open: true, price: "5", days: 365, foreverPrice: "60", approved: "0" } as NameOffer | null,
    names: [] as Array<{ name: string; primary: boolean; expires: number | "forever" | null; avatar: string | null; image: string | null }>,
    standing: "free",
    result: { submitted: true, admission: "accepted", finalized: true, txHash: "AA", receipt: { success: true } } as Record<string, unknown>,
    sent: [] as Array<{ contract: string; function: string; kwargs: Record<string, unknown>; chi?: number }>,
    failEstimate: false
  };
  const effects: Record<string, (kwargs: Record<string, any>) => void> = {
    approve: ({ amount }) => { chain.offer!.approved = amount.__fixed__; },
    mint_name: ({ name, forever }) => { chain.names.push({ name, primary: false, expires: forever ? "forever" : null, avatar: null, image: null }); },
    renew_name: ({ name, forever }) => { chain.names.find((item) => item.name === name)!.expires = forever ? "forever" : null; }
  };
  const answers: Record<string, (message: any) => unknown> = {
    wallet_get_name_offer: () => structuredClone(chain.offer),
    wallet_get_names: () => ({ names: structuredClone(chain.names), complete: true }),
    wallet_get_name_standing: () => chain.standing,
    wallet_get_name_pictures: () => [picture],
    wallet_get_name_picture: ({ text }) => (text === "con_nft/1" ? picture : null),
    wallet_estimate_transaction: () => {
      if (chain.failEstimate) throw new Error("Name already exists");
      return { estimated: 100, supply: 102, estimatedFee: "4", feePolicy: { txFeeMode: "paid_metered", chiRate: "25", maxTxChi: 200_000 } };
    },
    wallet_send_direct_transaction: ({ contract, function: name, kwargs, chi }) => {
      chain.sent.push({ contract, function: name, kwargs, chi });
      if (chain.result.finalized) effects[name]?.(kwargs);
      return chain.result;
    }
  };
  const said: string[] = [];
  const remembered: string[] = [];
  const announced: unknown[] = [];
  const host = {
    request: vi.fn(async (message: { type: string }) => answers[message.type]!(message)),
    state: () => state,
    draw: vi.fn(),
    say: (message: string) => { said.push(message); },
    fail: async (error: unknown) => { said.push((error as Error).message); },
    unlocked: vi.fn(async () => true),
    announce: (result: unknown) => { announced.push(result); },
    changed: vi.fn(),
    remembered: async () => remembered,
    remember: async (name: string) => { remembered.push(name); }
  };
  return { chain, answers, host, said, remembered, announced, page: new NamesPage(host as unknown as NamesHost) };
}

const owned = (name = "alice") => ({ name, primary: false, expires: 1, avatar: null, image: null });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("registering a name", () => {
  it("approves the price, registers after a review, and waits for the start time", async () => {
    const { chain, page, remembered, host, announced } = network();
    await page.open();
    await page.lookUp(" Alice ");
    expect(page.step).toEqual({ at: "offer", change: { kind: "register", name: "alice", term: "period" } });

    await page.approve();
    expect(chain.sent).toEqual([{ ...nameCalls.approve("5"), chi: undefined }]);
    expect(page.step).toMatchObject({ at: "review", estimate: { supply: 102, feePolicy: { chiRate: "25" } } });
    expect(remembered).toEqual([]);

    await page.send();
    expect(chain.sent[1]).toEqual({ ...nameCalls.register("alice"), chi: 102 });
    expect(remembered).toEqual(["alice"]);
    expect(announced).toHaveLength(2);
    expect(host.changed).toHaveBeenCalled();
    expect(page.step).toEqual({ at: "name", name: "alice" });
    expect(page.model().owned?.names[0]?.expires).toBeNull();

    // Changing the name now would cost more than the estimate says.
    await page.review({ kind: "choose", name: "alice" });
    expect(page.step).toEqual({ at: "name", name: "alice" });

    chain.names[0]!.expires = 7;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(page.model().owned?.names[0]?.expires).toBe(7);
    const reads = host.request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(host.request.mock.calls.length).toBe(reads);
    await page.review({ kind: "choose", name: "alice" });
    expect(page.step.at).toBe("review");
  });

  it("registers a name forever for its own price, with nothing to wait for", async () => {
    const { chain, page } = network();
    await page.open();
    await page.lookUp("alice");
    page.chooseTerm("forever");
    expect(page.step).toEqual({ at: "offer", change: { kind: "register", name: "alice", term: "forever" } });
    await page.approve();
    expect(page.step.at).toBe("review");
    await page.send();
    expect(chain.sent).toEqual([{ ...nameCalls.approve("60"), chi: undefined }, { ...nameCalls.register("alice", "forever"), chi: 102 }]);
    expect(page.model().owned?.names[0]?.expires).toBe("forever");
    await page.review({ kind: "choose", name: "alice" });
    expect(page.step.at).toBe("review");
  });

  it("compares the balance with the price that was chosen", async () => {
    const { chain, page, said } = network();
    chain.offer!.foreverPrice = "101";
    await page.open();
    await page.lookUp("alice");
    page.chooseTerm("forever");
    await page.approve();
    expect(chain.sent).toEqual([]);
    expect(said).toEqual([expect.stringContaining("101 XIAN")]);
    chain.offer = { ...chain.offer!, foreverPrice: "100", approved: "100" };
    await page.load();
    await page.review({ kind: "register", name: "alice", term: "forever" });
    expect(said[1]).toContain("fee");
    page.chooseTerm("period");
    await page.approve();
    expect(chain.sent[0]).toMatchObject(nameCalls.approve("5"));
  });

  it("does not go on with an allowance for the cheaper choice", async () => {
    const { page, chain, answers } = network();
    await page.open();
    await page.lookUp("alice");
    page.chooseTerm("forever");
    answers.wallet_get_name_offer = () => ({ ...chain.offer!, approved: "5" });
    await page.approve();
    expect(page.step.at).toBe("offer");
  });

  it("remembers the name before it sends: the popup may close meanwhile", async () => {
    const { chain, page, remembered, answers } = network();
    chain.offer!.approved = "5";
    await page.open();
    await page.lookUp("alice");
    await page.review({ kind: "register", name: "alice", term: "period" });
    answers.wallet_send_direct_transaction = () => {
      expect(remembered).toEqual(["alice"]);
      throw new Error("Connection lost");
    };
    await page.send();
    expect(remembered).toEqual(["alice"]);
    expect(page.step.at).toBe("review");
  });

  it("goes to nobody's name only", async () => {
    const { chain, page, said, remembered } = network();
    await page.open();
    for (const standing of ["taken", "contract", "invalid"]) {
      chain.standing = standing;
      await page.lookUp("alice");
      expect(page.step).toEqual({ at: "list" });
    }
    expect(new Set(said).size).toBe(3);
    chain.standing = "free";
    chain.offer!.open = false;
    await page.open();
    await page.lookUp("alice");
    expect(page.step).toEqual({ at: "list" });
    expect(said).toHaveLength(4);

    // A name the list lacks, on a node without an index.
    chain.standing = "own";
    chain.names = [owned()];
    await page.lookUp("alice");
    expect(remembered).toEqual(["alice"]);
    expect(page.step).toEqual({ at: "name", name: "alice" });
  });

  it("does not ask for a transaction the balance cannot pay", async () => {
    const { chain, page, said } = network();
    chain.offer!.price = "100";
    await page.open();
    await page.lookUp("alice");
    chain.offer!.approved = "100";
    await page.review({ kind: "register", name: "alice", term: "period" });
    expect(page.step.at).toBe("offer");
    expect(said[0]).toContain("fee");

    chain.offer = { ...chain.offer!, price: "101", approved: "0" };
    await page.open();
    await page.lookUp("alice");
    await page.approve();
    expect(chain.sent).toEqual([]);
    expect(said[1]).toContain("101 XIAN");
  });

  it("lets the network decide while the balance is unknown", async () => {
    const { chain, page, host, said } = network();
    host.state = () => ({ ...state, assetBalances: { currency: null } });
    await page.open();
    await page.lookUp("alice");
    await page.approve();
    expect(said).toEqual([]);
    expect(chain.sent).toHaveLength(1);
  });

  it("approves with a balance of exactly the price, and stays at the offer when that fails", async () => {
    const { chain, page, host } = network();
    chain.offer!.price = "100";
    await page.open();
    await page.lookUp("alice");
    host.unlocked.mockResolvedValueOnce(false);
    await page.approve();
    expect(chain.sent).toEqual([]);

    chain.result = { submitted: true, finalized: false, admission: "rejected", message: "no" };
    await page.approve();
    expect(chain.sent).toHaveLength(1);
    expect(page.step).toEqual({ at: "offer", change: { kind: "register", name: "alice", term: "period" } });
    expect(page.model().busy).toBe(false);
  });

  it("holds its buttons back while it works, and drops an answer nobody waits for", async () => {
    const { page, said, answers } = network();
    await page.open();
    answers.wallet_get_name_standing = () => new Promise((resolve) => setTimeout(() => resolve("taken"), 100));
    const search = page.lookUp("alice");
    expect(page.model().busy).toBe(true);
    page.back();
    expect(page.model().busy).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await search;
    expect(said).toEqual([]);
  });

  it("shows the new price when it rose during the approval", async () => {
    const { chain, page, answers } = network();
    await page.open();
    await page.lookUp("alice");
    const offers = [{ ...chain.offer!, price: "6", approved: "5" }];
    answers.wallet_get_name_offer = () => offers[0];
    await page.approve();
    expect(page.step.at).toBe("offer");
    expect(page.model().offer?.price).toBe("6");
  });
});

describe("changing a name", () => {
  it("sends each change to the registry", async () => {
    const { chain, page } = network();
    chain.names = [owned()];
    await page.open();
    for (const [change, call] of [
      [{ kind: "choose", name: "alice" }, nameCalls.choose("alice")],
      [{ kind: "picture", name: "alice", picture }, nameCalls.picture("alice", picture.avatar)],
      [{ kind: "unpicture", name: "alice" }, nameCalls.picture("alice", null)]
    ] as const) {
      page.openName("alice");
      await page.review(change);
      await page.send();
      expect(chain.sent.at(-1)).toEqual({ ...call, chi: 102 });
      expect(page.step).toEqual({ at: "name", name: "alice" });
    }
  });

  it("makes a name of a period one forever", async () => {
    const { chain, page } = network();
    chain.names = [owned()];
    await page.open();
    page.openOffer("alice");
    page.chooseTerm("forever");
    await page.approve();
    await page.send();
    expect(chain.sent.at(-1)).toEqual({ ...nameCalls.renew("alice", "forever"), chi: 102 });
    expect(page.model().owned?.names[0]?.expires).toBe("forever");
    // The choice belongs to an offer.
    page.chooseTerm("period");
    expect(page.step).toEqual({ at: "name", name: "alice" });
  });

  it("goes back where the review came from when it fails or is left", async () => {
    const { chain, page, said } = network();
    chain.names = [owned()];
    await page.open();
    page.openName("alice");
    page.openOffer("alice");
    expect(page.step).toEqual({ at: "offer", change: { kind: "renew", name: "alice", term: "period" } });
    chain.failEstimate = true;
    await page.review({ kind: "renew", name: "alice", term: "period" });
    expect(page.step.at).toBe("offer");
    expect(said).toEqual(["Name already exists"]);

    chain.failEstimate = false;
    await page.review({ kind: "renew", name: "alice", term: "period" });
    page.back();
    expect(page.step.at).toBe("offer");
    page.back();
    expect(page.step).toEqual({ at: "name", name: "alice" });
    page.back();
    expect(page.step).toEqual({ at: "list" });

    chain.result = { submitted: true, finalized: true, admission: "accepted", receipt: { success: false, message: "no" } };
    page.openName("alice");
    await page.review({ kind: "choose", name: "alice" });
    await page.send();
    expect(page.step).toEqual({ at: "name", name: "alice" });
  });

  it("picks a picture from the account's NFTs or by its name", async () => {
    const { chain, page, said } = network();
    chain.names = [owned()];
    await page.open();
    await page.openPictures("alice");
    expect(page.model().pictures).toEqual([picture]);
    await page.pickPicture(0);
    expect(page.step).toMatchObject({ at: "review", change: { kind: "picture", name: "alice", picture } });
    page.back();
    expect(page.step).toEqual({ at: "pictures", name: "alice" });
    await page.lookUpPicture("con_nft/2");
    expect(page.step.at).toBe("pictures");
    expect(said).toHaveLength(1);
    await page.lookUpPicture("con_nft/1");
    expect(page.step).toMatchObject({ at: "review", change: { picture } });
  });

  it("sends once, and never after the page was left or the wallet locked", async () => {
    const { chain, page, host } = network();
    chain.names = [owned()];
    await page.open();
    page.openName("alice");
    await page.review({ kind: "choose", name: "alice" });
    host.unlocked.mockResolvedValueOnce(false);
    await page.send();
    expect(chain.sent).toEqual([]);
    await Promise.all([page.send(), page.send()]);
    expect(chain.sent).toHaveLength(1);

    page.openName("alice");
    const late = page.review({ kind: "choose", name: "alice" });
    page.close();
    await late;
    expect(page.step).toEqual({ at: "list" });
    expect(page.model().owned).toBeNull();
    await page.send();
    expect(chain.sent).toHaveLength(1);
  });

  it("does not offer to resend a change whose result is unknown", async () => {
    const { chain, page } = network();
    chain.names = [owned()];
    chain.result = { submitted: true, admission: "unknown", finalized: false, txHash: "AA" };
    await page.open();
    page.openName("alice");
    await page.review({ kind: "choose", name: "alice" });
    await page.send();
    expect(page.step).toEqual({ at: "name", name: "alice" });
  });
});

describe("reading the names", () => {
  it("reports a failure on the page, and keeps what it knows", async () => {
    const { chain, page, answers, said } = network();
    const read = answers.wallet_get_names!;
    answers.wallet_get_names = () => { throw new Error("offline"); };
    await page.open();
    expect(page.model()).toMatchObject({ owned: null, error: "offline" });
    answers.wallet_get_names = read;
    chain.names = [{ ...owned(), expires: null }];
    await page.load();
    expect(page.model().error).toBeNull();
    answers.wallet_get_names = () => { throw new Error("offline"); };
    await vi.advanceTimersByTimeAsync(3_000);
    expect(page.model().owned?.names).toHaveLength(1);
    expect(said[0]).toContain("offline");
    answers.wallet_get_names = read;
    chain.names = [owned()];
    await vi.advanceTimersByTimeAsync(3_000);
    expect(page.model().owned?.names[0]?.expires).toBe(1);
  });

  it("reads one after the other, and ends with the latest state", async () => {
    const { chain, page, answers } = network();
    let running = 0;
    const read = answers.wallet_get_names!;
    answers.wallet_get_names = async (message) => {
      expect(++running).toBe(1);
      const answer = read(message);
      await new Promise((resolve) => setTimeout(resolve, 100));
      running--;
      return answer;
    };
    chain.names = [owned()];
    const first = page.open();
    await vi.advanceTimersByTimeAsync(50);
    chain.names = [owned("bob")];
    const second = page.load();
    await vi.advanceTimersByTimeAsync(300);
    await Promise.all([first, second]);
    expect(page.model().owned?.names.map(({ name }) => name)).toEqual(["bob"]);

    // The account changed while the page was reading.
    chain.names = [owned("old")];
    const late = page.load();
    await vi.advanceTimersByTimeAsync(50);
    chain.names = [owned("new")];
    const fresh = page.open();
    await vi.advanceTimersByTimeAsync(60);
    expect(page.model().owned).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    await Promise.all([late, fresh]);
    expect(page.model().owned?.names.map(({ name }) => name)).toEqual(["new"]);
  });

  it("asks a network without a registry for nothing else", async () => {
    const { chain, page, host } = network();
    chain.offer = null;
    await page.open();
    expect(page.model()).toMatchObject({ offer: null, owned: { names: [], complete: true } });
    expect(host.request).toHaveBeenCalledTimes(1);
  });
});
