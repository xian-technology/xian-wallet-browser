import { describe, expect, it } from "vitest";

import { renderNames, type NamesModel } from "./names-view";

const ACCOUNT = "ab".repeat(32);
const EXPIRES = Date.UTC(2027, 11, 23, 12);
const alice = { name: "alice", primary: true, expires: EXPIRES, avatar: null, image: null };
const picture = { avatar: "xsc005:con_nft/<i>1</i>", title: "Gift <b>", image: "data:image/png;base64,AA" };
const model: NamesModel = {
  account: ACCOUNT,
  balance: "42.5",
  step: { at: "list" },
  offer: { open: true, price: "5", days: 365, approved: "0" },
  owned: { names: [alice], complete: true },
  pictures: null,
  error: null,
  busy: false
};
const html = (change: Partial<NamesModel> = {}) => renderNames({ ...model, ...change });
const review = { at: "review", from: { at: "list" }, estimate: { estimated: 100, supply: 102 }, chiRate: 25, context: {} as never } as const;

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
    expect(html()).toContain("5 XIAN for 365 days");
    expect(html({ offer: { ...model.offer!, days: 1 } })).toContain("5 XIAN for 1 day.");
    expect(html({ offer: { ...model.offer!, open: false } })).toContain("does not register new names");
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
    expect(page()).not.toContain("data-name-unpicture");
    // The record of an NFT that was sold has no picture, and still can go.
    expect(page({ avatar: "xsc005:con_nft/1" })).toContain("data-name-unpicture");
    expect(page()).toContain("data-name-renew");
    expect(page()).not.toContain("disabled");
    expect(page()).toContain("Set a picture");
    expect(page({ avatar: "xsc005:con_nft/1" })).toContain("Change picture");
    expect(page()).toContain("This is your primary name");
    expect(page({ primary: false })).not.toContain("This is your primary name");
    // A name that was transferred meanwhile.
    expect(html({ step: { at: "name", name: "gone" } })).toContain('data-name-open="alice"');
  });

  it("holds every change back until its time is known", () => {
    const waiting = page({ expires: null, primary: false, avatar: "xsc005:con_nft/1" });
    expect(waiting).toContain("next block");
    expect(waiting).not.toContain("Yours until");
    expect(page()).toContain("Yours until");
    expect(waiting.match(/data-name-(renew|choose|pictures|unpicture)/g)).toHaveLength(4);
    expect(waiting.match(/ disabled/g)).toHaveLength(4);
  });
});

describe("an offer", () => {
  const offer = (approved: string, kind: "register" | "renew" = "register") =>
    html({ step: { at: "offer", change: { kind, name: kind === "renew" ? "alice" : "carol" } }, offer: { ...model.offer!, approved } });

  it("asks for an approval of exactly the price, unless there is one", () => {
    expect(offer("4.99")).toContain("Approve 5 XIAN");
    expect(offer("4.99")).not.toContain("data-name-review");
    expect(offer("5")).toContain("data-name-review");
    expect(offer("5")).not.toContain("Approve");
  });

  it("shows price, period and balance", () => {
    for (const text of ["5 XIAN", "365 days", "42.5 XIAN"]) expect(offer("0")).toContain(text);
    expect(offer("0")).not.toContain("Expires");
    expect(offer("0")).toMatch(/Register<\/h1>[\s\S]*This name is free[\s\S]*Period/);
    expect(offer("0", "renew")).toMatch(/Renew<\/h1>[\s\S]*before it expires[\s\S]*Adds[\s\S]*Expires[\s\S]*2027/);
    expect(html({ step: { at: "offer", change: { kind: "register", name: "carol" } }, busy: true })).toMatch(/data-name-approve disabled/);
  });
});

describe("the review", () => {
  it("names the change, the transaction and its fee", () => {
    const page = html({ step: { ...review, change: { kind: "register", name: "alice" } } });
    for (const text of ["Register name", "con_nameservice", "mint_name", "5 XIAN", "100 (~4 XIAN)"]) expect(page).toContain(text);
    expect(html({ step: { ...review, change: { kind: "choose", name: "alice" } } })).not.toContain("5 XIAN");
  });

  it("shows the picture it sets, escaped", () => {
    const page = html({ step: { ...review, change: { kind: "picture", name: "alice", picture } } });
    expect(page).toContain(picture.image);
    expect(page).toContain("Gift &lt;b&gt;");
    expect(page).not.toMatch(/<b>|<i>/);
  });
});

describe("the pictures", () => {
  const page = (pictures: NamesModel["pictures"]) => html({ step: { at: "pictures", name: "alice" }, pictures });

  it("lists the account's NFTs, whose titles are foreign text", () => {
    const list = page([picture]);
    expect(list).toContain('data-name-picture="0"');
    expect(list).toContain("Gift &lt;b&gt;");
    expect(list).not.toMatch(/<b>|<i>/);
    expect(page([])).toContain("No NFTs found");
    expect(page(null)).toContain("Looking for your NFTs");
    expect(page([])).toContain('id="picture-text"');
  });
});

it("shows what is being sent", () => {
  expect(html({ step: { at: "sending", label: "Registering alice" } })).toContain("Registering alice…");
});
