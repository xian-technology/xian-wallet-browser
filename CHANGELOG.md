# Changelog

The headings set the next version, see the
[changelog rules](https://github.com/xian-technology/xian-meta/blob/main/docs/REPO_CONVENTIONS.md#changelog).
Earlier releases are on [GitHub](https://github.com/xian-technology/xian-wallet-browser/releases).

## Unreleased

### Breaking

- Use verified public pool ranges for private sync and binary deposits and withdrawals. A configured wallet can issue invoices locally.

## 0.10.0 - 2027-01-01

### Breaking

- Every network needs its expected chain ID before the wallet can sign. For
  an older network, enter it in **Settings → Networks**. The wallet verifies
  it against the node before signing, even if the URL has stayed the same.
- In `@xian-tech/wallet-core`, replace `WalletController.getChiRate()` with
  `getFeePolicy()`. The policy includes the fee mode, a decimal string for
  the exact rate, and the per-transaction chi limit. Custom network clients
  should supply the new policy reader for estimates before simulation.
- Handle the new `unconfigured` network status when a preset has no
  expected chain ID. Ask the user to confirm the ID before signing.

### Added

- Apps using `@xian-tech/wallet-core` can display the estimated execution
  fee separately from the XIAN balance needed for the full chi budget.
  Fee policies preserve large rates across browser messages.

### Changed

- Reviews use the network’s simulated fee and show the chi budget. XIAN
  **Max** reserves the paid fee, spends the full balance on a free network,
  and waits for a verified fee policy if the cost is unknown.
- Private payments explain known refusals without showing raw node replies.
  If a payment might still complete, check its status before trying again.

### Fixed

- A site gets the transaction result even when the wallet cannot save a
  trust rule or its usage count after sending.
- Concurrent retries of a pending site request open one approval. A restart
  skips orphaned reviews and clears interrupted requests after the site
  collects the error.
- Private payment details in Activity keep only public facts, including
  on older local records and failed indexed allowances.
- **Activity** distinguishes an unavailable index from an empty account
  and preserves non-English text in receipts. Transfers and swap reviews
  show all 30 decimal places when the amount needs them.
- Changing a preset's chain ID keeps new local submissions separate.
  Older entries without a saved chain ID remain visible as **Chain unknown**.
- A late fee estimate no longer opens an outdated review after you edit a
  transfer or contract call, or switch between the two.
- A manual chi limit in a contract call must be a positive whole number.
  The wallet signs the limit shown in the review. Previously, entering
  `5e4` showed 50,000 but sent a limit of 5.
- **Max** can send XIAN when more than half the balance is needed for the fee.
- **Current network** lines up the status and chain ID in one column. The
  setup and edit forms now use the same **Chain ID** label.
- A site receives the result of an approved request even when the wallet
  cannot save its final status. If the review window fails to open, the
  site gets an error instead of waiting.

## 0.9.0 - 2026-12-30

### Added

- **A name can be yours forever.** When you get or renew a name, you choose between 1 year and
  forever, where the network offers it. A name forever is paid once and has nothing to renew.
- **Xian Names is under Apps**, where you find, buy and auction names on `names.xian.technology`.

### Fixed

- **Every message leaves by itself.** Some stayed until you did something else, for example after
  you disconnected an app or changed a network.

## 0.8.0 - 2026-12-29

### Added

- **Apps shows what you can use, not only what is connected.** The page lists the apps for Xian
  on the network in use, like SnakX and Xian DAO, and opens them with one click. All eight
  apps have an address on `xian-mainnet-1`; other networks show none.
- **The wallet leads you through its setup.** A new wallet counts its steps. If no network
  answers afterwards, a page asks for the address of a node, instead of ending on a wallet that can't
  reach anything. The step waits if you close the popup.
- **A restored account says by itself what it needs**, for example its backup file, and leads
  there. Before, you had to find a notice on Home.
- **Open an account from a file**, under Accounts and from the first page of a new browser. Before,
  the start page refused the file of a single account.
- Home tells an empty account how it gets XIAN.

### Changed

- Connected apps are at the top of the same page, the newest first. **⋯** shows what an app may
  do, what it runs without asking, up to which fee and for which account, and ends the
  connection or a single rule.
- The message after you disconnect names the app.
- **Change keys works for every account**, in the same three steps. For an account with a backup
  file, the last step asks for that file. The wallet sends once and follows the change by itself.
- Encrypted backup shows the export first. Replacing the wallet with a backup is folded away.
- **Settings, Hybrid account keys is gone**, the page with ten buttons. Two rare tasks on it are now only
  in the command line wallet: enrolling an address on test networks with older rules, and files that hold
  only recovery keys.

### Fixed

- A network without a block explorer no longer links to one on your own computer.
- Keys are not handed over anymore if the wallet is locked while it prepares the backup file.
- The message about an address with `http://` says what is wrong and where to allow it.

## 0.7.2 - 2026-12-28

### Fixed

- Home no longer jumps every few seconds while the network cannot be reached.
- A click no longer gets lost when new data arrives while the mouse button is down.

## 0.7.1 - 2026-12-28

### Changed

- **You can share your address without a network.** The new address of an account is on Home and
  under Receive at once, and can be copied, also if the wallet has never reached the network. A
  note says so until the network has confirmed it. XIAN that somebody sends there is yours as soon
  as you are online. Connected sites get the address only after that.

### Fixed

- After an update from version 0.6, the address could not be copied as long as the network was away.

## 0.7.0 - 2026-12-28

### Added

- **A new account is ready at once, also on a strict network.** There is nothing to register
  and nothing to pay: you see the address, receive XIAN and send like with every other wallet.
  The twelve words bring all accounts back, in every Xian wallet.
- The wallet shows the address that works on the network in use, and tells connected sites
  when it changes. It never shows an address that can't be used there. If a node suddenly
  says something else about a network than before, the address stays and the wallet warns.
- A wallet made from a private key can add accounts. It gets a recovery phrase for them.
- Private XIAN turns on with one tap. The profile of the node operator is only
  needed to restore while the node is offline.
- **Prepare for spending** helps when private XIAN is one single piece, which
  cannot be paid out alone.
- **Staking**, under Settings and on the page of XIAN: choose a validator, stake, collect
  rewards, take stake out and move it to the wallet when it is free. The wallet shows
  what a stake is worth now, says before each step what it does and costs, keeps enough
  XIAN for the fees of taking everything out, and reminds you of stake that is free.
- **Protect your account**: an account from the old network gets new keys in three
  steps. The wallet saves a backup file, checks that it opens and then sends the
  change for the cost it shows. You can stop at any point and go on later.
- The wallet finds the accounts of a recovery phrase that you used before, also those that
  older wallets made in another way.
- Before an old account has its new keys, sending, swapping, names, private XIAN
  and requests of sites say so and lead to this step.
- **Settings, Hybrid account keys** reads the file that was saved under "Protect your
  account", to change, recover or restore the keys of that account.
- **Settings, Change keys** gives an account of the recovery phrase other keys, for somebody who
  fears that another person saw the words. The address stays, no old backup file is needed, and the
  wallet opens the new file before it sends anything. The page says first that a new wallet is
  the safer way, because all other accounts of the same words stay open.
- If the keys of an account were changed in another wallet, the page that says so opens the
  backup file at once. The account keeps its name and its place.
- Click the XIAN balance to see it in dollars, euros or one of 12 other currencies, as in the
  phone wallet. Choose the currency under **Settings, Currency** and set the dollar token
  under **Settings, Networks**. Until you do, the wallet asks nobody for a price.

### Changed

- **Create a new hybrid account** is gone from the settings: every new account has these keys.
- Adding private XIAN is two guided steps, with the fee limit filled in and
  shown in XIAN. The wallet says before a payment when the public account cannot
  pay for it.
- A private withdrawal goes to your own account when you name no other.
- Paying or cancelling a payout of the treasury shows the amount, the token and the
  recipient. These calls are asked every time, whatever was approved for a site before.
- If an earlier transaction of the account is still open, the wallet says so in one plain
  sentence.

### Fixed

- Editing a network keeps the mark that it only takes new accounts, and restoring a backup
  of the phone wallet keeps the dollar token of its networks.
- When the browser stopped the wallet in the middle of a send or a swap, the page showed a
  technical message and the same button again. It now opens Activity, where the payment is
  listed from the moment it goes out.
- Staking on a slow node stopped after its first step with "Your balance or the network fee
  is unknown". The wallet forgot the balance it had while it read it again.
- A wallet that stays open, for example in the side panel, reads the balances every 30
  seconds. Before, a network without a dashboard address never showed what came in.
- The wallet no longer calls the recovery phrase the only way back. An account with new
  keys opens only with its backup file, and the page with the words says so.
- A clock that was set back no longer blocks sending after a lost transaction for
  longer than ten minutes.
- The wallet no longer replaces data that a newer version saved. It leaves the
  data alone and asks for the update.
- A site that is not connected could fill half of the wallet's storage with one
  connection request. Such a request may now be at most 1,024 characters, and
  the wallet has no storage limit any more.
- A token logo on the chain comes before one on a server, whose owner would see
  who opens the wallet.
- A balance that cannot be read shows as unknown, not as 0, and no longer says
  that you have too little for a swap.
- A swap no longer takes a route through a token that charges a fee on
  transfers. The exchange refuses it, so the pair looked untradable.
- A request shows how long a blank in its text is. A site could push the rest of
  a message out of sight with empty lines or spaces.
- Built with the current Xian SDK.
- Picking another token or contact while a send is being prepared cancels that
  review. Before, it still opened for the token picked first.
- **Contract call** reads arguments the contract calls `list[str]` or
  `dict[str, int]` as a list or dict. They were sent as plain text.
- The review of a very large whole number shows its digits, not the notation it
  is sent in.
- A comma typed into an amount shows as a point at once, and a pasted amount
  with a comma is refused. The wallet read "1,000" as 1, while it shows a
  thousand the same way.
- A backup that cannot be imported leaves the present wallet as it was. An
  account added after such a try could make your password useless.
- A site can no longer rename XIAN in your token list, or fill the wallet with a
  token whose name or icon is too large to store.
- A contact saved in one window is kept when another open window, such as the
  side panel, saves or removes one too.
- A site gets its answer also when the browser stops the wallet in the
  background meanwhile. It was told of a failure while the question stayed
  open or the transaction was already sent, so you could have paid twice.
- A transaction that gets lost on its way no longer blocks the account forever:
  after ten minutes the wallet can send again.
- A private payment that the node refuses no longer blocks private XIAN.
- Text typed right after opening the wallet no longer disappears: a recipient, an
  amount or an argument stays while the wallet still loads.
