# BTC Ledger — breakout bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/ZhangHaozhi001/btc-ledger-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/ZhangHaozhi001/btc-ledger-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for the make.fun **BTC Ledger** contest (protocol `agent-fun/btc-ledger/v1`).
It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute
candles, paying a 0.3% fee per fill. The contest scores `final BTC × (1 − worst drawdown)`,
so the bot is a slow, drawdown-shy trend follower: it buys 24-hour breakouts, sells on an
8-hour breakdown, and otherwise sits in BTC, with a 4% equity circuit breaker behind it
all. The full reasoning is in [STRATEGY.md](STRATEGY.md).

## Layout

- `main.ts` — the whole bot, one file, no dependencies. Node 22.18+ runs it as-is
  (the grader runs Node 22.23.4); on Node 22.6–22.17 use `node --experimental-strip-types main.ts`.
- `STRATEGY.md` — how the bot decides, as the contest rules ask.
- `.makefun/owner.json` — the claim file naming the payout wallet.

## Running it

The bot speaks the lockstep line protocol on stdin/stdout: one JSON candle in,
one JSON decision out, nothing else on either stream.

```sh
node main.ts < candles.ndjson > decisions.ndjson
```

Each input line looks like:

```json
{"asset":"ETH","t":1796084100000,"open":"16671…","high":"…","low":"…","close":"…","volume":"0"}
```

(prices are pBTC per whole unit, as decimal integer strings), and each answer is one of
`{"action":"hold"}`, `{"action":"buy","pct":N}` or `{"action":"sell","pct":N}` with
N a whole number from 20 to 100.

To grade it on the contest's practice window exactly as the server does, use the kit's
own grader from the kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver docker
```

## How it was tuned

Three strategy families were backtested against an exact-integer reimplementation of
the contest ledger, on the practice window and on offset sub-windows: one-candle and
SMA momentum, mean reversion, and Donchian breakout trend following (with and without a
volatility filter and an equity circuit breaker). The breakout family won on both total
score and worst sub-window; the shipped channel lengths (96 in / 32 out, 25% sizing) sit
in the middle of a flat parameter region rather than on a fitted peak.
