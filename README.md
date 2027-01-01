# xian-wallet-browser

[![CI](https://github.com/xian-technology/xian-wallet-browser/actions/workflows/validate.yml/badge.svg)](https://github.com/xian-technology/xian-wallet-browser/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

`xian-wallet-browser` is the Xian wallet for Chrome and other Chromium browsers.
People use it to hold accounts, send and swap tokens, and approve what websites
ask for. The repo contains the extension and `@xian-tech/wallet-core`, the wallet
logic it is built on.

The [user guide](https://docs.xian.technology/tools/xian-wallet-browser) explains
the wallet screen by screen. The other wallets are
[`xian-wallet-app`](https://github.com/xian-technology/xian-wallet-app) and
[`xian-wallet-cli`](https://github.com/xian-technology/xian-wallet-cli). If you
build a website, connect to the wallet with
[`xian-js`](https://github.com/xian-technology/xian-js).

## Overview

```mermaid
flowchart LR
  Core["@xian-tech/wallet-core"] --> Extension["MV3 wallet extension"]
  SDK["xian-js client and provider"] --> Core
  Extension --> Popup["Popup and approval UI"]
  Extension --> Background["Background service worker"]
  Extension --> Content["Content and inpage bridge"]
  Dapp["Dapp"] --> Content
  Content --> Provider["Injected provider"]
  Provider --> Background
  Background --> Node["Xian node"]
```

The wallet has two layers. `wallet-core` owns keys, accounts, approval policy,
durable request state and transaction classification. The extension owns the
browser transport, the popup, the approval pages and storage.

| Task | Where it lives | Notes |
| --- | --- | --- |
| Create, restore, lock and unlock | `wallet-core`, popup | secrets stay inside the wallet and are never exposed while it is locked |
| Send tokens, also to names | popup | the review is bound to the account and network it was made for |
| Swap tokens | `wallet-core`, popup | uses the DEX contract `con_dex`, with slippage, deadline and automatic approval |
| Pay and receive privately | private pages | native XIAN with one-time invoices; see [Private XIAN](#private-xian) |
| Names and pictures | popup | register, renew and show XSC-006 names |
| Staking | popup | stake with a validator, collect rewards, take out |
| Connect a site | content and inpage bridge, approval page | `window.xian`, as `xian-js` defines it |
| Sign a message | provider bridge, approval page | bound to the chain and account; the site gets only the signature |
| Prepare, sign and send for a site | provider bridge, `@xian-tech/client` | automatic sends use ordered nonces; prebuilt transactions with the same nonce cannot run at the same time |
| Track a token | provider bridge, token list | a site can ask for it |
| Switch networks | popup | connected sites are told about the change |
| Balance in another currency | popup | click the XIAN balance; the price comes from the DEX pool with the network's dollar token, other currencies from `api.frankfurter.dev` |
| Activity | popup | indexed history where the node has it, and what this wallet sent |

## Quick Start

To use the wallet, download the zip from the
[latest release](https://github.com/xian-technology/xian-wallet-browser/releases),
extract it, open `chrome://extensions`, enable **Developer mode** and choose
**Load unpacked**. It needs version 123 or newer.

To build it, you need Node.js and a sibling checkout of
[`xian-js`](https://github.com/xian-technology/xian-js):

```text
.../xian/
  xian-js/
  xian-wallet-browser/
```

```bash
cd ../xian-js
npm install
npm run build

cd ../xian-wallet-browser
npm install
npm run build
```

Load `apps/wallet-extension/dist` as an unpacked extension. For something to talk
to, start a [localnet](https://github.com/xian-technology/xian-stack#quick-start)
and set its RPC URL and chain ID in the wallet's network settings.

## Testing with a Site

The browser example in `xian-js` calls everything the wallet offers:

```bash
cd ../xian-js
npm run dev --workspace example-browser-dapp
```

The extension puts the provider into each page:

```ts
const accounts = await window.xian?.provider?.request({
  method: "xian_requestAccounts",
});
```

Sites can pass tagged numeric arguments on all supported browsers. Native `bigint`
in extension messages needs Chromium 148 or newer.

## Behavior to Know

**Networks.** RPC presets need an HTTP or HTTPS URL. A remote HTTP endpoint needs
an explicit opt-in. Loopback works without it. Enter the expected chain ID
provided by the network operator. For older presets, use **Settings → Networks**
and edit the network to confirm its ID. Signing requires an online node that
reports that ID. A reset that reuses both the URL and ID cannot be distinguished
by this check. Earlier Activity entries without an ID show **Chain unknown**
and have no explorer links.

New wallets expect `xian-local-1` at `http://127.0.0.1:26657`. For the default
Malachite localnet, add `http://127.0.0.1:37000` and `xian-malachite-local-1` instead.

**Reviews.** A simple send puts hex recipients into their lowercase form before the
review. If another wallet page changes the account or network, the review must be
done again. Advanced call arguments keep their exact values. Transfers and calls
use `xian_vm_v2`; enter exact amounts as decimal text.

**Transaction fees.** The review shows the simulated execution fee and, when
different, the budget you need with the wallet’s extra chi. On a paid network
half of unused chi is charged. **Max** leaves room for the budget. On a free
network transactions still use chi and must fit the limit, but the XIAN fee
is zero. If a node skips the simulation or omits fee details, the wallet checks
its committed fee policy. While the policy is unavailable, XIAN **Max** is
disabled. Check the cost before approving a manual chi limit.

**Site approvals.** A retry of a pending request shares the original review.
After a restart the wallet reopens only reviews still linked to a waiting
request. If the wallet cannot remember your choice to trust a site, the
current transaction keeps its result. You may need to approve the next call.

**Pending transactions.** If a transfer, call or swap is pending, the popup closes
the review. Check Activity for the outcome before you prepare another one. When a
site asks for a receipt and the wait times out, it gets the observed admission and
the hash with `finalized: false`.

### Private XIAN

**Send → Send privately** and **Receive → Receive privately** pay and receive native
XIAN on a network with the private pool. The wallet asks
the node you selected, so turn it on with one you run or trust. Each one-time invoice is for one payer; compare its
SHA-256 fingerprint over a channel you trust. **Settings → Private XIAN** has the
balance, the encrypted backup, funding and withdrawals. Funding and withdrawals
are public, and the public account pays the fees. The
[private wallet guide](https://docs.xian.technology/tools/xian-wallet-browser#private-xian)
covers fees, funding and recovery.

When the node refuses a payment, the wallet explains known causes without
showing the node's raw reply. If it cannot confirm the outcome, check the
saved transaction in **Private XIAN** before starting another payment.

### Accounts

A new account is ready at once, on every network: its address is shown as soon as the
wallet has reached the network once, and there is nothing to register or to pay. The
twelve words bring all accounts back, here and in the other Xian wallets.

- An account of a phrase has two addresses: one for strict networks and one for all others.
  The wallet shows the one that works on the network in use, and connected sites get it.
- An address that can't be used on a network is never shown. If a node suddenly says something
  else about a network than the wallet learned before, the wallet keeps the address and warns.
- On a strict network, a new account can't sign messages for sites. Sending works.

**Settings → Change keys** gives an account other keys in three steps, once it has sent
something: save the new backup file, open it once, confirm the price. For an account of the
twelve words, the words hold the authority for it. An account that has a backup file needs that
file for the last step. Afterwards only the new file opens the account.

**Settings → Accounts → Open an account from a file** adds an account whose keys are in a file.
Receive checks the address against the network before it shows a QR code. Enrolling an address on a
test network with older rules, and files that hold only recovery keys, are left to the
[command line wallet](https://docs.xian.technology/tools/xian-wallet-cli#approve-offline-and-change-keys).

## Principles

- **The wallet is a product, not an SDK example.** UX, approvals, permissions,
  recovery and storage decisions live here.
- **The provider contract lives in `xian-js`.** Changes to it land there first.
- **Domain logic stays in `wallet-core`.** Custody, recovery, approvals and
  provider enforcement do not depend on a transport or a UI.
- **Pages cannot manage the wallet.** The background worker binds provider calls to
  the frame origin that the browser reports. Content scripts can send only provider
  messages; management and approval need the packaged popup or approval page. Opaque
  origins are rejected.
- **One look.** Colours, type and controls come from `public/base.css`;
  `src/popup/*-view.ts` turn state into markup and `src/popup/index.ts` wires it
  up. Red is kept for signing and for what needs the user. The theme uses
  `light-dark()`, which is why Chrome 123 is the minimum.

## Key Directories

- `packages/wallet-core/` — `@xian-tech/wallet-core`: custody, recovery, approvals,
  durable request state and provider enforcement
- `apps/wallet-extension/` — the extension: background, content and inpage scripts,
  popup, approval and private payment pages
- `scripts/` — release helpers
- `docs/` — architecture, backlog, QA checklist, UX review and releases

## Validation

```bash
npm install
npm run validate

# Browser-level coverage (Playwright)
npx playwright install chromium
npm run test:browser --workspace xian-wallet-extension
npm run test:visual  --workspace xian-wallet-extension
```

`apps/wallet-extension/tests/account-setup.spec.ts` walks every way to an account, from the first page to
a payment: new, recovery phrase, private key, backup file, file of one account, no network.
The other two wallets have the same file. Extend all three when the setup changes.

To send a real transfer through the extension, set `XIAN_LIVE_SDK_RPC` to a
disposable free-metered V2 node and `XIAN_WALLET_TEST_FUNDING_KEY` to a funded
development key:

```bash
npm run test:browser --workspace xian-wallet-extension -- live-node.spec.ts
```

## Releases

Releases are tags of the form `vX.Y.Z`. All packages in this repo share one
version, which is independent of `xian-js`. Local development uses the sibling SDK
through npm `overrides`; published artifacts resolve it from npm. See
[docs/RELEASING.md](docs/RELEASING.md).

## Related Docs

- [AGENTS.md](AGENTS.md) — guidance for AI agents and contributors
- [docs/README.md](docs/README.md) — index of internal docs
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — components and dependency direction
- [docs/BACKLOG.md](docs/BACKLOG.md) — open work and follow-ups
- [docs/RELEASING.md](docs/RELEASING.md) — tag-based release process
- [docs/QA_CHECKLIST.md](docs/QA_CHECKLIST.md) — pre-release QA checklist
- [docs/UX_REVIEW.md](docs/UX_REVIEW.md) — UX review notes

## License

MIT, see [LICENSE](LICENSE).
