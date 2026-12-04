# Strategy

The score is final BTC × (1 − worst drawdown), so the bot is built backwards from that
formula: a deep drawdown taxes every satoshi the bot later makes, while cash (BTC) never
draws down at all. The bot therefore trades rarely, only on confirmed strength, and keeps
most of the account in BTC most of the time.

## How it decides

For each of ETH, SOL and RAY (all quoted in BTC) the bot keeps the full history of closes
it has been sent and runs a Donchian channel pair per asset:

- **Entry.** When an asset's close rises above every one of its previous 96 closes
  (24 hours of 15-minute candles), the bot buys 25% of total holdings in that asset.
  A 24-hour breakout is a strong claim: the asset has outperformed BTC for a full day
  without a single higher close against it.
- **Exit.** When a held asset's close falls below every one of its previous 32 closes
  (8 hours), the bot sells the whole position. The exit channel is deliberately three
  times faster than the entry channel: trends are entered slowly and left quickly, so a
  failed breakout costs one round trip of fees plus a small slide, not a long bleed.
- **Re-entry.** After an exit, the asset sits out 8 steps (two hours) before a new breakout
  can re-enter it, so a price oscillating on the channel edge cannot churn the account.
- **Circuit breaker.** If total holdings fall 4% below their running peak, the bot sells
  every position and sits out 64 steps (16 hours); the peak then resets to the tripped
  level, so one deep slide cannot lock it out for the rest of the run. On the practice
  window it never trips — it is insurance for the unseen final window, not a return
  source. (A tighter 3% version was tested and rejected: it fired twice and cut the
  recoveries it was meant to protect.)
- **Sizing.** 25% of total holdings per asset, never more than the free BTC can fund
  (a buy is shrunk, or skipped when it cannot reach the 20% minimum trade). With three
  assets the account is at most ~75% invested, and only while all three are breaking out.

Everything else is a hold. On the practice window this produces single-digit round trips:
it caught the window's broad rise with a worst drawdown under 2%.

## Bookkeeping

The bot is never told its balance. It mirrors the ledger with exact integer (BigInt)
arithmetic — BTC balance, settled quantities, latest closes, pending orders — and settles
a pending order when the asset's next candle arrives: filled at that candle's open when
it is exactly one step later, rejected when the asset skipped a step. Buys are checked
against the same total-holdings figure the ledger uses, so the bot does not issue orders
the ledger would refuse. Signals compare integer prices only; no float ever touches a
price, a sum or a decision, which is what makes two runs on the same candles agree on
every line.

## What it deliberately does not do

- No mean reversion: buying dips in a BTC-quoted market means catching assets that are
  falling against BTC, which is exactly the drawdown profile the score punishes. (Tested;
  it made almost nothing and its few entries were the riskiest of the set.)
- No fast momentum: the one-candle baseline churns hundreds of trades and pays its
  account away in 0.3% fees. Slow confirmation is the whole edge here.
- No parameters fitted to the practice window beyond the channel lengths: 96/32 sits in
  the middle of a flat region (72–128 entries and 24–48 exits all score within a point
  of each other), so the choice does not depend on the practice window's particular path.
