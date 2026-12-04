// BTC Ledger bot: slow Donchian breakout trend following, sized for a shallow drawdown.
//
// The contest scores final BTC x (1 - worst drawdown), so this bot is built backwards from
// that formula: it would rather miss a move than sit through a deep one. It only buys an
// asset whose close has just broken above every close of the last 24 hours (96 candles),
// holds 25% of total holdings per asset at most, and sells everything in an asset once its
// close falls under the lowest close of the last 8 hours (32 candles). Most candles are
// answered with a hold; on the practice window it trades single-digit times. Behind it
// all sits an equity circuit breaker: a 4% fall from the running peak flattens every
// position and keeps the bot in BTC for 64 steps, so one bad slide cannot compound.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle per line on stdin, quoted in BTC
// (pBTC per whole unit, integer strings), one JSON decision per line on stdout:
// {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}, N in 20..100.
// An order fills at the open of the asset's next candle with a 0.3% fee. The bot never sees
// its balance, so it mirrors the ledger itself: balances, quantities and pending orders are
// tracked with exact BigInt arithmetic, and a pending order is settled when the asset's next
// line arrives (filled at that candle's open when it is exactly one step later, rejected
// when the asset skipped a step). No floats touch money or signals: channel highs and lows
// are compared as BigInts, so two runs on the same candles answer identically, always.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const FEE_NUM = 9970n; // a fill keeps 99.7% of the gross: the 0.3% fee
const FEE_DEN = 10_000n;

const ENTRY_N = 96; // closes in the entry channel: 24 hours
const EXIT_N = 32; // closes in the exit channel: 8 hours
const SIZE_PCT = 25; // one position's target size, percent of total holdings
const REENTRY_STEPS = 8; // steps to sit out after an exit before re-entering that asset
const BREAKER_DROP_PCT = 4; // equity fall from its running peak that trips the circuit breaker
const BREAKER_HALT_STEPS = 64; // steps the breaker keeps the bot flat: 16 hours
const UNIVERSE = ['ETH', 'SOL', 'RAY'] as const;

const HOLD = { action: 'hold' } as const;

interface Pending {
  side: 'buy' | 'sell';
  t: number;
  amount: bigint; // a buy's spend in pBTC, or a sell's quantity in 10^-12 units
}

interface AssetState {
  closes: bigint[]; // every close seen, oldest first; at most one window plus the current one is read
  qty: bigint; // settled quantity held
  pending: Pending | null;
  lastExitStep: number; // step index of the last sell fill that emptied the position
}

const states = new Map<string, AssetState>();
const latest = new Map<string, bigint>(); // each asset's latest close, for valuing holdings
let btc = PBTC; // settled BTC balance, pBTC
let stepIdx = -1; // index of the current 15-minute step, counted off the lines' close times
let lastT: number | null = null;
let peakEquity = 0n; // highest total holdings seen so far, the breaker's reference
let haltUntilStep = -1_000_000_000; // while stepIdx is below this, the breaker keeps the bot flat

function stateOf(asset: string): AssetState {
  let s = states.get(asset);
  if (s === undefined) {
    s = { closes: [], qty: 0n, pending: null, lastExitStep: -1_000_000_000 };
    states.set(asset, s);
  }
  return s;
}

const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;
const valueAt = (qty: bigint, price: bigint): bigint => (qty * price) / PBTC;

/** Total holdings as the ledger counts them: BTC plus every position at its latest close. */
function equityView(): bigint {
  let e = btc;
  for (const a of UNIVERSE) {
    const s = states.get(a);
    if (s !== undefined && s.qty > 0n) {
      const p = latest.get(a);
      if (p !== undefined) e += valueAt(s.qty, p);
    }
  }
  return e;
}

/** BTC a new buy may still spend: the balance less the spends of buys not yet settled. */
function btcAvail(): bigint {
  let waiting = 0n;
  for (const a of UNIVERSE) {
    const p = states.get(a)?.pending;
    if (p !== undefined && p !== null && p.side === 'buy') waiting += p.amount;
  }
  return btc - waiting;
}

/**
 * Settle the asset's pending order against this line: it filled at this candle's open when
 * the line is exactly one step after the decision, and was rejected when the asset had no
 * candle at the step in between (its next line then closes later than that).
 */
function settle(asset: string, s: AssetState, t: number, open: bigint): void {
  const p = s.pending;
  if (p === null) return;
  s.pending = null;
  if (t !== p.t + STEP_MS) return; // rejected: no candle at the next step
  if (p.side === 'buy') {
    const q = (afterFee(p.amount) * PBTC) / open;
    if (q === 0n) return; // rejected at the fill: nothing bought, no BTC taken
    btc -= p.amount;
    s.qty += q;
  } else {
    btc += afterFee(valueAt(p.amount, open));
    s.qty -= p.amount;
    if (s.qty === 0n) s.lastExitStep = stepIdx;
  }
}

/** Buy SIZE_PCT of total holdings, shrunk to what the free BTC can fund; null when it cannot reach the 20% floor. */
function buy(asset: string, s: AssetState, e: bigint): object | null {
  let pct = SIZE_PCT;
  let spend = (e * BigInt(pct)) / 100n;
  const avail = btcAvail();
  if (spend > avail) {
    pct = e > 0n ? Number((avail * 100n) / e) : 0;
    spend = (e * BigInt(pct)) / 100n;
  }
  if (pct < 20 || spend <= 0n) return null;
  s.pending = { side: 'buy', t: lastT as number, amount: spend };
  return { action: 'buy', pct };
}

/** Sell the whole position (a 100% sell is at least the whole position by the rules); null when there is none. */
function sellAll(asset: string, s: AssetState, e: bigint): object | null {
  if (s.qty <= 0n) return null;
  const price = latest.get(asset);
  if (price === undefined) return null;
  const q = (e * PBTC) / price; // the quantity a 100% sell asks for
  const amount = q >= s.qty ? s.qty : q;
  if (amount <= 0n) return null;
  s.pending = { side: 'sell', t: lastT as number, amount };
  return { action: 'sell', pct: 100 };
}

/** Entry: the close just broke above every one of the previous ENTRY_N closes. */
function entrySignal(s: AssetState): boolean {
  const cl = s.closes;
  if (cl.length < ENTRY_N + 1) return false;
  const c = cl[cl.length - 1]!;
  for (let i = cl.length - 1 - ENTRY_N; i < cl.length - 1; i++) {
    if (cl[i]! >= c) return false;
  }
  return true;
}

/** Exit: the close just fell below every one of the previous EXIT_N closes. */
function exitSignal(s: AssetState): boolean {
  const cl = s.closes;
  if (cl.length < EXIT_N + 1) return false;
  const c = cl[cl.length - 1]!;
  for (let i = cl.length - 1 - EXIT_N; i < cl.length - 1; i++) {
    if (cl[i]! <= c) return false;
  }
  return true;
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const s = stateOf(asset);
  if (t !== lastT) {
    stepIdx += 1;
    lastT = t as number;
  }
  settle(asset, s, t as number, BigInt(open));
  latest.set(asset, BigInt(close));
  s.closes.push(BigInt(close));

  const e = equityView();
  if (e > peakEquity) peakEquity = e;
  if (
    stepIdx >= haltUntilStep &&
    peakEquity > 0n &&
    e * 100n <= peakEquity * BigInt(100 - BREAKER_DROP_PCT)
  ) {
    // Circuit breaker: holdings fell BREAKER_DROP_PCT off their peak. Flatten everything
    // (each position sells as its next line arrives) and sit out BREAKER_HALT_STEPS. The
    // peak resets to the tripped level, so one deep slide cannot lock the bot out forever.
    haltUntilStep = stepIdx + BREAKER_HALT_STEPS;
    peakEquity = e;
  }

  if (s.qty > 0n) {
    if (stepIdx < haltUntilStep || exitSignal(s)) return sellAll(asset, s, e) ?? HOLD;
    return HOLD;
  }
  if (stepIdx < haltUntilStep) return HOLD;
  if (stepIdx - s.lastExitStep < REENTRY_STEPS) return HOLD;
  if (entrySignal(s)) return buy(asset, s, e) ?? HOLD;
  return HOLD;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
