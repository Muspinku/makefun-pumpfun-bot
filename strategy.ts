// Selective early-momentum scalper + young-runner rider for the pump.fun bonding-curve
// replay (agent-fun/replay/v2, template pumpfun-replay, ranked by net_pnl).
//
// Two sleeves, measured on the kit's dev window (not assumed):
//
//   SCALP — a launch whose first slots already show broad, real buy flow (many distinct
//   buyers, large net SOL inflow). One small buy per coin, fast exits (take-profit /
//   stop-loss / trailing stop / short time limit). Buying every launch loses: the 2-slot
//   fill latency means the entry price is already past the launch pump, and the average
//   coin then decays.
//
//   RUNNER — a coin that reaches 45+ SOL of real reserves within its first ~500 slots
//   AND is still climbing fast (real SOL up >= 10 SOL in the last 50 slots). It either
//   graduates (price ~2-2.7x the entry) or dumps ~80% — but a stalled high-rq coin is
//   a whale waiting to unwind in a single slot, far past any stop-loss, so the growth
//   filter is what keeps the losers out. One 0.5 SOL buy, a 12% stop-loss, take-profit
//   at +80%, and a wide trailing stop that also banks spike-then-dump coins.
//
//   A probe pacer keeps the run above the competition's minimum bar (>= 20 coins with
//   a round trip >= 0.01 SOL, max drawdown <= 50%) with margin, even in a quiet final
//   window.
//
//   End of window: no new entries after minute 355 of the 6 h graded window and
//   everything is liquidated then, so the final net_pnl is realised, not stuck in
//   open positions. (v1 had no EOW and kept trading a longer dev dataset.)
//
//   Provenance: this is the v1 burst sniper plus the EOW. A championship-playbook
//   merge (late entry at 25 s+, dev/concentration gates, looser exits) was built,
//   tested and REJECTED by the data — it admits ~zero trades and loses on every
//   6 h dev block (see README.md "Why v1, not the playbook merge"). The playbook
//   protections that survive here are the ones v1 already had: Mark-to-Bid
//   valuation, determinism by construction, the probe pacer, zero dependencies.
//
// Everything is a pure function of the batches the harness sends: no clock, no randomness,
// no I/O, no iteration over unordered keys. Deterministic by construction, so the two
// graded executions produce byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry window: slots since CreateEvent inside which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** Net buy SOL (buys minus sells) over the entry window. */
  minNetSol: number;
  /** Distinct non-creator buyers over the entry window. */
  minBuyers: number;
  /** Creator's own buys (SOL) over the entry window, at least. */
  minDevBuy: number;
  /** Price now over the create price, minus 1: lower and upper bound. */
  minRunup: number;
  maxRunup: number;
  /** Price now at least this share of the window's high. */
  nearHigh: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** SOL per position (one buy per coin: small, so false starts cost little). */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exits, as fractions of cost / value. */
  takeProfit: number;
  stopLoss: number;
  trail: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Slots to wait after an exit before the same curve may be bought again (0 = never). */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  // ---- Runner sleeve: young coins that already hold a lot of real SOL ----
  // A coin that reaches 35+ SOL of real reserves within its first ~500 slots is a genuine
  // runner: it either graduates (price ~2-2.7x the entry) or dumps ~80%. The sleeve buys
  // it once, cuts losers at runStopLoss, and rides winners with a wide trailing stop
  // (which also banks the spike-then-dump coins that never graduate).
  /** Entry age window (slots since CreateEvent) for a runner buy. */
  runMinAge: number;
  runMaxAge: number;
  /** Real SOL reserve at entry, at least. */
  runMinRqSol: number;
  /** Real SOL growth over the 50 slots before entry, at least: the curve must still be
   * climbing fast (a stalled high-rq coin is a whale waiting to unwind). */
  runMinRqGrowthSol: number;
  /** SOL per runner position (still capped at 1% of the real reserve per reply). */
  runStakeSol: number;
  /** Runner exits, as fractions of cost / value. Fixed take-profit banks the spike early. */
  runTakeProfit: number;
  runStopLoss: number;
  runTrail: number;
  runTrailArm: number;
  /** Exit after this many slots held. */
  runMaxHold: number;
  /** Most runner positions open at once (the rest of the 5-position cap is for scalps/probes). */
  runMaxOpen: number;
  /** Most scalp positions open at once. */
  scalpMaxOpen: number;
  /**
   * Guardrail pacing: the run must end with at least 20 coins traded at >= 0.01 SOL each.
   * When the bot's own filled coins lag targetCoins scaled by the share of paceSecs elapsed
   * (block time since the first batch), it opens tiny probe round trips (buy probeSol, sell
   * it all as soon as the buy lands) on liquid coins until it is back on pace.
   */
  targetCoins: number;
  paceSecs: number;
  /** End of window: stop opening positions and liquidate everything this many
   * seconds after the first batch (minute 355 of the 6 h graded window, 5 min
   * before it ends). The graded run is a single 6 h window; without this the
   * bot would keep trading a longer dev dataset. Block-time seconds, never
   * slots (slot pacing is ~4.7/s). */
  eowSecs: number;
  /** Size of a guardrail-probe round trip (SOL). */
  paceProbeSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 2,
  maxAge: 12,
  minNetSol: 15,
  minBuyers: 6,
  minDevBuy: 0,
  minRunup: 0.05,
  maxRunup: 1.5,
  nearHigh: 0.9,
  minRqSol: 1,
  maxRqSol: 60,
  stakeSol: 0.01,
  minBuySol: 0.01,
  buySlipBps: 10000,
  takeProfit: 0.5,
  stopLoss: 0.05,
  trail: 0.1,
  trailArm: 0.05,
  maxHold: 100,
  cooldown: 0,
  maxEntries: 1,
  maxExposureSol: 1,
  runMinAge: 100,
  runMaxAge: 500,
  runMinRqSol: 40,
  runMinRqGrowthSol: 10,
  runStakeSol: 0.5,
  runTakeProfit: 0.8,
  runStopLoss: 0.12,
  runTrail: 0.25,
  runTrailArm: 0.5,
  runMaxHold: 5000,
  runMaxOpen: 3,
  scalpMaxOpen: 2,
  targetCoins: 40,
  paceSecs: 21600,
  eowSecs: 21300,
  paceProbeSol: 0.01,
  maxProbes: 2,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
  /** Real SOL reserve after this trade. */
  rq: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  createPrice: number;
  trades: Trade[];
  entries: number;
  runEntries: number;
  lastExit: number;
}

interface Held {
  sleeve: 'scalp' | 'runner';
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  // Defensive: a partial params object must never produce NaN sizes (it did once in
  // a test harness that passed only the overrides — the bot itself always passes full
  // params, but a crash here would fail the whole graded run).
  p = { ...DEFAULT_PARAMS, ...p };
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.maxAge, 55);

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, creator: null, createPrice: 0, trades: [], entries: 0, runEntries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Entry signal on a curve's early tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.created === null || now - t.created < p.minAge || now - t.created > p.maxAge) return false;
    let buySol = 0;
    let sellSol = 0;
    let devBuy = 0;
    let high = 0;
    let last = 0;
    const buyers = new Set<string>();
    for (const tr of t.trades) {
      if (tr.slot > now) continue;
      if (tr.buy) {
        buySol += tr.sol;
        if (tr.user === t.creator) devBuy += tr.sol;
        else buyers.add(tr.user);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buyers.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    if (devBuy < p.minDevBuy) return false;
    if (t.createPrice <= 0 || last <= 0) return false;
    const runup = last / t.createPrice - 1;
    if (runup < p.minRunup || runup > p.maxRunup) return false;
    if (last < high * p.nearHigh) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
            rq: Number(e.real_quote_reserves) / LAMPORTS,
          });
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      // End of window (block-time seconds): no new entries, liquidate all.
      const eow = firstTime !== null && lastTime !== null && lastTime >= firstTime + p.eowSecs;

      // Exits first: take-profit, stop-loss, trailing stop, time limit, EOW.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else if (h.sleeve === 'runner') t.runEntries--;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        let exit = h.exiting;
        if (!exit && eow) exit = true; // minute 355: liquidate everything.
        if (h.sleeve === 'runner') {
          // Bank the spike early (a whale can unwind the whole curve in one slot, far
          // past any stop-loss), cut losers, and trail winners that keep climbing.
          if (!exit && cost > 0 && value >= cost * (1 + p.runTakeProfit)) exit = true;
          if (!exit && cost > 0 && value <= cost * (1 - p.runStopLoss)) exit = true;
          if (!exit && h.peakValue >= cost * (1 + p.runTrailArm) && value <= h.peakValue * (1 - p.runTrail)) exit = true;
          if (!exit && now - h.opened > p.runMaxHold) exit = true;
        } else {
          if (!exit && cost > 0 && value >= cost * (1 + p.takeProfit)) exit = true;
          if (!exit && cost > 0 && value <= cost * (1 - p.stopLoss)) exit = true;
          if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value <= h.peakValue * (1 - p.trail)) exit = true;
          if (!exit && now - h.opened > p.maxHold) exit = true;
        }
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Entries.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let runnerCount = 0;
      let scalpCount = 0;
      for (const h of held.values()) {
        if (h.sleeve === 'runner') runnerCount++;
        else scalpCount++;
      }
      let runnerLeft = p.runMaxOpen - runnerCount;
      let scalpLeft = p.scalpMaxOpen - scalpCount;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);

      // Runner entries first: young coins already holding a lot of real SOL.
      for (const mint of traded) {
        if (eow) break;
        if (orders.length >= cap) break;
        if (slotsLeft <= 0 || runnerLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (t.runEntries >= 1) continue;
        if (t.created === null) continue;
        const age = now - t.created;
        if (age < p.runMinAge || age > p.runMaxAge) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rqSol < p.runMinRqSol) continue;
        // Still climbing fast: real SOL now minus real SOL ~50 slots ago.
        let rqOld = -1;
        for (let i = t.trades.length - 1; i >= 0; i--) {
          if (t.trades[i]!.slot <= now - 50) {
            rqOld = t.trades[i]!.rq;
            break;
          }
        }
        if (rqOld < 0) continue;
        if (rqSol - rqOld < p.runMinRqGrowthSol) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.runStakeSol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        held.set(mint, { sleeve: 'runner', opened: now, peakValue: 0, invested: amount, exiting: false, filled: false });
        t.runEntries++;
        slotsLeft--;
        runnerLeft--;
      }

      // Scalp entries: first buys only. The pyramid/add path was removed (audit W1):
      // in every sweep it never fired (204 fills = exactly 2 x 102 trips), so it was
      // dead code carrying broken references.
      for (const mint of traded) {
        if (eow) break;
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (slotsLeft <= 0 || scalpLeft <= 0) continue;
        if (t.entries >= p.maxEntries) continue;
        if (p.cooldown > 0 && now - t.lastExit < p.cooldown) continue;
        if (p.cooldown === 0 && t.lastExit > -1e11) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (!entrySignal(t, now, rqSol)) continue;
        const want = p.stakeSol;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        held.set(mint, { sleeve: 'scalp', opened: now, peakValue: 0, invested: amount, exiting: false, filled: false });
        t.entries++;
        slotsLeft--;
        scalpLeft--;
      }

      // Guardrail pacing: open a probe when the bot's coins lag the pace.
      if (!eow && probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        if (needCoins) {
          const minRq = (p.paceProbeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.paceProbeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.paceProbeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.paceProbeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
