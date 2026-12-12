# Architecture

`xian-wallet-browser` owns the browser-wallet product line for Xian.

Current units:

- `@xian-tech/wallet-core`: wallet-domain logic for approvals, permissions,
  encrypted custody, recovery phrases, network presets, and durable
  provider-request handling
- `apps/wallet-extension`: the MV3 browser wallet app built on top of
  `@xian-tech/wallet-core`

External dependencies:

- `@xian-tech/client` from the sibling `xian-js` repo for network access and tx
  signing primitives
- `@xian-tech/provider` from the sibling `xian-js` repo for the injected-provider
  contract and provider error surface

Dependency direction:

- `apps/wallet-extension` depends on `@xian-tech/wallet-core` and `@xian-tech/provider`
- `@xian-tech/wallet-core` may depend on `@xian-tech/client` and `@xian-tech/provider`
- `@xian-tech/wallet-core` must stay UI-agnostic and must not depend on browser
  extension APIs

Design boundaries:

- browser-extension transport and DOM rendering stay in app-level code
- approval policy, permission enforcement, and custody state stay in
  `@xian-tech/wallet-core`
- every durable approval is bound to the account, active network preset, RPC,
  and reviewed chain; a context change makes the request ineligible for
  execution, including after a service-worker or browser restart
- dapp-requested chain switches require an existing connection and a dedicated
  approval before the wallet changes its global active network
- one cached `XianClient` per network keeps SDK nonce reservation and ambiguous
  broadcast quarantine effective across concurrent approvals; automatic
  `sendCall` and direct-wallet sends use that ordered lifecycle
- each automatic send gets its own SDK `XianSigner`. A custom
  `WalletNetworkClient.sendTx` must use its `signTransaction` callback and await
  `onPreparedTransaction` before broadcast. This binds the pending nonce to
  the correct signed transaction when approvals overlap.
- prepared transactions remain explicit-nonce snapshots, while wallet-core
  rejects concurrent broadcasts with the same chain, sender, and nonce
- wallet-core reports transaction observations with the account and network
  used for execution. The background worker owns the fallback activity journal
  and serializes writes. It merges observations by transaction hash and keeps
  known outcomes when a later observation provides less evidence. Popup and
  side-panel views read indexed history and this local journal.
- external message approvals sign the versioned Xian envelope bound to the
  reviewed active chain and account; raw signing remains transaction-internal
- the repo is browser-product-first, not a general SDK workspace
- if a future hosted wallet or PWA is built, it should live here as another app
