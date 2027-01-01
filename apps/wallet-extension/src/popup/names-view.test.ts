import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderNames, type NamesModel } from "./names-view";

const ACCOUNT = "ab".repeat(32);
const EXPIRES = Date.UTC(2027, 11, 23, 12);
const alice = { name: "alice", primary: true, expires: EXPIRES, avatar: null, image: null };
const picture = { avatar: "xsc005:con_nft/<i>1</i>", title: "Gift <b>", image: "data:image/png;base64,AA" };
const model: NamesModel = {
  account: ACCOUNT,
  balance: "42.5",
  step: { at: "list" },
  offer: { open: true, price: "5", days: 365, foreverPrice: "10000", approved: "0" },
  owned: { names: [alice], complete: true },
  pictures: null,
  error: null,
  busy: false
};
const html = (change: Partial<NamesModel> = {}) => renderNames({ ...model, ...change });
const review = { at: "review", from: { at: "list" }, estimate: { estimated: 100, supply: 102, estimatedFee: "4", feePolicy: { txFeeMode: "paid_metered", chiRate: "25", maxTxChi: 200_000 } }, context: {} as never } as const;

beforeEach(() => { vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 12) }); });
afterEach(() => { vi.useRealTimers(); });

describe("the list of names", () => {
  it("shows each name with its expiry date and marks the primary one", () => {
    const list = html({ owned: { names: [alice, { ...alice, name: "bob", primary: false }], complete: true } });
    expect(list).toMatch(/data-name-open="alice"[\s\S]*Until [^<]*2027[\s\S]*Primary[\s\S]*data-name-open="bob"/);
    expect(list.match(/Primary/g)).toHaveLength(1);
    expect(html()).not.toContain("No names yet");
    expect(html({ offer: undefined })).toContain("Loading");
    expect(html({ busy: true })).toMatch(/type="submit"[^>]*disabled/);
    expect(html()).not.toMatch(/type="submit"[^>]*disabled/);
  });

  it("says what a name costs before one is typed", () => {
    expect(html()).toContain("5 XIAN for 1 year or 10,000 XIAN forever");
    expect(html({ offer: { ...model.offer!, days: 30 } })).toContain("5 XIAN for 30 days");
    expect(html({ offer: { ...model.offer!, days: 1 } })).toMatch(/5 XIAN for 1 day\b/);
    const yearly = html({ offer: { ...model.offer!, foreverPrice: null } });
    expect(yearly).toContain("5 XIAN for 1 year.");
    expect(yearly).not.toContain("forever");
    expect(html({ offer: { ...model.offer!, open: false } })).toContain("does not register new names");
  });

  it("asks for the first name louder than for another", () => {
    const first = html({ owned: { names: [], complete: true } });
    expect(first).toContain("Get a name");
    expect(first).toMatch(/type="submit" class="button"/);
    expect(html()).toContain("Get another name");
    expect(html()).toMatch(/type="submit" class="button secondary"/);
    expect(html({ offer: { ...model.offer!, open: false } })).toContain("Look up a name");
  });

  it("shows a name without an end as such", () => {
    const list = html({ owned: { names: [{ ...alice, expires: "forever" }], complete: true } });
    expect(list).toContain("Yours forever");
    expect(list).not.toMatch(/Until|next block|Expires soon/);
  });

  it("warns in the last 30 days of a name", () => {
    const until = (expires: number | null) => html({ owned: { names: [{ ...alice, expires }], complete: true } });
    const day = 86_400_000;
    expect(until(Date.now() + 30 * day)).toContain("Expires soon");
    expect(until(Date.now() + 31 * day)).not.toContain("Expires soon");
    expect(until(null)).not.toContain("Expires soon");
  });

  it("tells an empty list from one that is loading, incomplete or impossible", () => {
    const none = { names: [], complete: true };
    expect(html({ owned: none })).toContain("No names yet");
    expect(html({ owned: { names: [], complete: false } })).toContain("no index");
    expect(html()).not.toContain("no index");
    expect(html({ owned: null, offer: undefined })).toContain("Loading");
    const missing = html({ offer: null, owned: none });
    expect(missing).toContain("no name registry");
    expect(missing).not.toContain("<form");
    const failed = html({ owned: null, offer: undefined, error: "No <answer>" });
    expect(failed).toContain("No &lt;answer&gt;");
    expect(failed).toContain("data-names-retry");
  });
});

describe("one name", () => {
  const page = (change = {}) => html({ step: { at: "name", name: "alice" }, owned: { names: [{ ...alice, ...change }], complete: true } });

  it("offers what can be done with it", () => {
    expect(page()).not.toContain("data-name-choose");
    expect(page({ primary: false })).toContain("data-name-choose");
    expect(page()).toContain("data-name-renew");
    expect(page()).not.toContain("disabled");
    expect(page()).toContain("One of your NFTs");
    expect(page()).toMatch(/<strong>alice<\/strong>[\s\S]*Primary name[\s\S]*data-name-pictures/);
    expect(page({ primary: false })).not.toContain("Primary name");
    // A name that was transferred meanwhile.
    expect(html({ step: { at: "name", name: "gone" } })).toContain('data-name-open="alice"');
  });

  it("puts the renewal first when the name expires soon", () => {
    const soon = page({ primary: false, expires: Date.now() + 86_400_000 });
    expect(soon).toMatch(/banner-warning[\s\S]*others can register it[\s\S]*data-name-renew[\s\S]*data-name-choose/);
    expect(page({ primary: false })).toMatch(/data-name-choose[\s\S]*data-name-renew/);
    expect(page()).not.toContain("banner-warning");
  });

  it("leads to the choice of time from its renewal", () => {
    expect(page()).toMatch(/Renew or keep forever[\s\S]*From 5 XIAN/);
    const yearly = html({ step: { at: "name", name: "alice" }, offer: { ...model.offer!, foreverPrice: null } });
    expect(yearly).toMatch(/>Renew<[\s\S]*5 XIAN for 1 year/);
    expect(yearly).not.toContain("forever");
  });

  it("has nothing to renew when it is bought forever", () => {
    const forever = page({ expires: "forever", primary: false });
    expect(forever).toContain("Yours forever");
    expect(forever).not.toMatch(/data-name-renew|next block|disabled|until/);
    expect(forever).toContain("data-name-choose");
  });

  it("holds every change back until its time is known", () => {
    const waiting = page({ expires: null, primary: false, avatar: "xsc005:con_nft/1" });
    expect(waiting).toContain("next block");
    expect(waiting).not.toContain("Yours until");
    expect(page()).toContain("Yours until");
    expect(waiting.match(/data-name-(renew|choose|pictures)/g)).toHaveLength(3);
    expect(waiting.match(/ disabled/g)).toHaveLength(3);
  });
});

describe("an offer", () => {
  const offer = (approved: string, kind: "register" | "renew" = "register", term: "period" | "forever" = "period") =>
    html({ step: { at: "offer", change: { kind, name: kind === "renew" ? "alice" : "carol", term } }, offer: { ...model.offer!, approved } });

  it("lets the user choose between a period and forever", () => {
    const chosen = (page: string) => page.match(/data-name-term="(\w+)" aria-pressed="true"/g);
    expect(offer("0")).toMatch(/1 year[\s\S]*5 XIAN[\s\S]*Forever[\s\S]*10,000 XIAN/);
    expect(chosen(offer("0"))).toEqual(['data-name-term="period" aria-pressed="true"']);
    expect(chosen(offer("0", "register", "forever"))).toEqual(['data-name-term="forever" aria-pressed="true"']);
    // The choice shows price and period already.
    expect(offer("0")).not.toMatch(/>(Price|Period)</);
    const yearly = html({ step: { at: "offer", change: { kind: "register", name: "carol", term: "period" } }, offer: { ...model.offer!, foreverPrice: null } });
    expect(yearly).not.toMatch(/data-name-term|orever/);
    expect(yearly).toMatch(/>Price<[\s\S]*5 XIAN[\s\S]*>Period<[\s\S]*1 year/);
  });

  it("asks for the price of forever, and shows no end date for it", () => {
    const forever = offer("5", "register", "forever");
    expect(forever).toMatch(/Step 1 of 2[\s\S]*Approve 10,000 XIAN/);
    expect(forever).not.toContain("Yours until");
    expect(offer("9999", "renew", "forever")).toMatch(/Renew<\/h1>[\s\S]*Approve 10,000 XIAN/);
    expect(offer("10000", "renew", "forever")).toContain("Step 2 of 2");
  });

  it("says that paid time does not make forever cheaper", () => {
    expect(offer("0", "renew", "forever")).toContain("not deducted");
    expect(offer("0", "renew")).not.toContain("not deducted");
    expect(offer("0", "register", "forever")).not.toContain("not deducted");
  });

  it("asks for an approval of exactly the price, unless there is one", () => {
    expect(offer("4.99")).toMatch(/Step 1 of 2[\s\S]*Approve 5 XIAN/);
    expect(offer("5")).toContain("Step 2 of 2");
    expect(offer("4.99")).not.toContain("data-name-review");
    expect(offer("5")).toContain("data-name-review");
    expect(offer("5")).not.toContain("Approve");
  });

  it("says that a balance is unknown instead of 0", () => {
    const page = html({ step: { at: "offer", change: { kind: "register", name: "carol", term: "period" } }, balance: null });
    expect(page).toMatch(/You have[\s\S]*unknown/);
    expect(page).not.toMatch(/\b0 XIAN/);
  });

  it("shows price, period and balance", () => {
    for (const text of ["5 XIAN", "1 year", "42.5 XIAN"]) expect(offer("0")).toContain(text);
    // A renewal adds to the time that is left.
    expect(offer("0")).toMatch(/Register<\/h1>[\s\S]*This name is free[\s\S]*Yours until[\s\S]*2027/);
    expect(offer("0", "renew")).toMatch(/Renew<\/h1>[\s\S]*before it expires[\s\S]*Yours until[\s\S]*2028/);
    expect(html({ step: { at: "offer", change: { kind: "register", name: "carol", term: "period" } }, busy: true })).toMatch(/data-name-approve disabled/);
  });
});

describe("the review", () => {
  it("names the change, the transaction and its fee", () => {
    const page = html({ step: { ...review, change: { kind: "register", name: "alice", term: "period" } } });
    for (const text of ["Register name", "con_nameservice", "mint_name", "5 XIAN", "100 (~4 XIAN)"]) expect(page).toContain(text);
    expect(html({ step: { ...review, change: { kind: "choose", name: "alice" } } })).not.toContain("5 XIAN");
  });

  it("names the time that is bought", () => {
    const paid = (kind: "register" | "renew", term: "period" | "forever") => html({ step: { ...review, change: { kind, name: "alice", term } } });
    expect(paid("renew", "period")).toMatch(/Renew this name[\s\S]*5 XIAN[\s\S]*1 year[\s\S]*Renew name/);
    expect(paid("renew", "forever")).toMatch(/Keep this name forever[\s\S]*10,000 XIAN[\s\S]*Forever[\s\S]*Keep forever/);
    expect(paid("register", "forever")).toMatch(/Register this name[\s\S]*10,000 XIAN[\s\S]*Forever[\s\S]*Register name/);
  });

  it("shows the picture it sets, escaped", () => {
    const page = html({ step: { ...review, change: { kind: "picture", name: "alice", picture } } });
    expect(page).toContain(picture.image);
    expect(page).toContain("Gift &lt;b&gt;");
    expect(page).not.toMatch(/<b>|<i>/);
  });
});

describe("the pictures", () => {
  const page = (pictures: NamesModel["pictures"], avatar: string | null = null) =>
    html({ step: { at: "pictures", name: "alice" }, pictures, owned: { names: [{ ...alice, avatar }], complete: true } });

  it("lists the account's NFTs, whose titles are foreign text", () => {
    const list = page([picture]);
    expect(list).toContain('data-name-picture="0"');
    expect(list).toContain("Gift &lt;b&gt;");
    expect(list).not.toMatch(/<b>|<i>/);
    expect(page([])).toContain("No NFTs found");
    expect(page(null)).toContain("Looking for your NFTs");
    expect(page([])).toContain('id="picture-text"');
  });

  it("folds the form away while there are NFTs to pick", () => {
    expect(page([])).toMatch(/<details[^>]* open/);
    expect(page([picture])).toContain('id="picture-text"');
    expect(page([picture])).not.toMatch(/<details[^>]* open/);
    expect(page(null)).not.toMatch(/<details[^>]* open/);
  });

  it("marks the picture that is set, and removes it", () => {
    expect(page([picture])).not.toMatch(/aria-current|data-name-unpicture/);
    expect(page([picture], picture.avatar)).toMatch(/data-name-picture="0"[^>]*aria-current="true"[^>]*disabled/);
    expect(page([picture], picture.avatar)).toContain("data-name-unpicture");
    // The record of an NFT that was sold has no picture, and still can go.
    expect(page([], "xsc005:con_nft/sold")).toContain("data-name-unpicture");
  });
});

it("shows what is being sent", () => {
  expect(html({ step: { at: "sending", label: "Registering alice" } })).toContain("Registering alice…");
});
