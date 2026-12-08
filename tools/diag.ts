// Diagnostic: where does the v2 hardened gate reject coins?
//
//   node tools/diag.ts <kit dir>
//
// Walks the dev dataset once, maintaining the same per-mint tape the strategy
// keeps, and for every coin aged 25-180 s records the furthest gate stage it
// ever reaches (scalp band) plus the distribution of the key metrics at fixed
// sample ages. Read-only: it never runs the strategy, it mirrors its gate.
//
// Stages: 0 age, 1 curve band, 2 rq bounds, 3 not dev-sold, 4 dev share,
// 5 OFI ratio+buyers, 6 net SOL, 7 runup+nearHigh, 8 concentration, 9 PASS.

import { loadDataset } from './sim.ts';

const LAMPORTS = 1e9;
const kit = process.argv[2]!;
const ds = loadDataset(kit);

interface Trade {
  time: number;
  buy: boolean;
  sol: number;
  tokens: number;
  user: string;
  price: number;
  rq: number;
}
interface Tape {
  createdTime: number | null;
  creator: string | null;
  createPrice: number;
  initVt: number;
  initRt: number;
  totalSupply: number;
  trades: Trade[];
  holdings: Map<string, number>;
  devSold: boolean;
  lastBuyTime: number;
  maxStage: number;
  sampled: Set<number>;
}
const tapes = new Map<string, Tape>();
const tapeOf = (mint: string): Tape => {
  let t = tapes.get(mint);
  if (t === undefined) {
    t = { createdTime: null, creator: null, createPrice: 0, initVt: 0, initRt: 0, totalSupply: 0, trades: [], holdings: new Map(), devSold: false, lastBuyTime: -1, maxStage: -1, sampled: new Set() };
    tapes.set(mint, t);
  }
  return t;
};

const stageNames = ['age 5-180s', 'curve 5-60%', 'rq 1-60', 'not dev-sold', 'dev share<=6%', 'OFI>=2.0 & buyers>=6', 'net>=15 SOL', 'runup+nearHigh', 'concentration', 'PASS'];
const stageCount = new Array<number>(10).fill(0);
const SAMPLE_AGES = [30, 60, 120, 180];
const samples: Record<number, { curve: number[]; ratio: number[]; buyers: number[]; net: number[]; devShare: number[]; top1: number[]; top5: number[]; runup: number[] }> = {};
for (const a of SAMPLE_AGES) samples[a] = { curve: [], ratio: [], buyers: [], net: [], devShare: [], top1: [], top5: [], runup: [] };

const curveProgress = (t: Tape, vtNow: number): number => (t.initRt > 0 && t.initVt > 0 ? (t.initVt - vtNow) / t.initRt : 0);
const concentration = (t: Tape): { top1: number; top5: number } => {
  if (t.totalSupply <= 0) return { top1: 0, top5: 0 };
  const es: [string, number][] = [];
  for (const [u, v] of t.holdings) if (v > 0) es.push([u, v]);
  es.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const top1 = es.length > 0 ? es[0]![1] / t.totalSupply : 0;
  let top5 = 0;
  for (let i = 0; i < Math.min(5, es.length); i++) top5 += es[i]![1];
  return { top1, top5: top5 / t.totalSupply };
};

let lastTime = 0;
for (const e of ds.events) {
  if (e.block_time !== null && e.block_time > lastTime) lastTime = e.block_time;
  if (e.event === 'CreateEvent') {
    const t = tapeOf(e.mint);
    t.createdTime = e.block_time ?? lastTime;
    t.creator = e.creator;
    t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
    t.initVt = Number(e.virtual_token_reserves);
    t.initRt = Number(e.real_token_reserves);
    t.totalSupply = Number(e.token_total_supply) / 1e6;
  } else if (e.event === 'TradeEvent') {
    const t = tapeOf(e.mint);
    const time = e.block_time ?? lastTime;
    const sol = Number(e.sol_amount) / LAMPORTS;
    t.trades.push({ time, buy: e.is_buy, sol, tokens: Number(e.token_amount) / 1e6, user: e.user, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves), rq: Number(e.real_quote_reserves) / LAMPORTS });
    const prev = t.holdings.get(e.user) ?? 0;
    t.holdings.set(e.user, prev + (e.is_buy ? Number(e.token_amount) / 1e6 : -Number(e.token_amount) / 1e6));
    if (!e.is_buy && e.user === t.creator) t.devSold = true;
    if (e.is_buy) t.lastBuyTime = time;
    if (t.createdTime === null) continue;
    const age = time - t.createdTime;
    if (age < 5 || age > 180) continue;
    // Compute every metric first (so sampling covers all coins, not just passers).
    const vtNow = Number(e.virtual_token_reserves);
    const rqSol = Number(e.real_quote_reserves) / LAMPORTS;
    const curve = curveProgress(t, vtNow);
    const devShare = t.creator !== null ? (t.holdings.get(t.creator) ?? 0) / (t.totalSupply > 0 ? t.totalSupply : 1) : 0;
    // Trailing-30s stats (recent price action) and cumulative stats (OFI).
    let buyVol = 0;
    let sellVol = 0;
    const buyers = new Set<string>();
    let high = 0;
    let last = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.time < time - 30) break;
      if (tr.buy) {
        buyVol += tr.sol;
        if (tr.user !== t.creator) buyers.add(tr.user);
      } else sellVol += tr.sol;
      if (tr.price > high) high = tr.price;
      if (last === 0) last = tr.price;
    }
    let cumBuy = 0;
    let cumSell = 0;
    const cumBuyers = new Set<string>();
    for (const tr of t.trades) {
      if (tr.buy) {
        cumBuy += tr.sol;
        if (tr.user !== t.creator) cumBuyers.add(tr.user);
      } else cumSell += tr.sol;
    }
    const ratio = cumSell > 0 ? cumBuy / cumSell : cumBuy > 0 ? Infinity : 0;
    const runup = t.createPrice > 0 && last > 0 ? last / t.createPrice - 1 : -1;
    const conc = concentration(t);
    // Sample metric distributions at fixed ages (first trade at-or-after each age).
    for (const a of SAMPLE_AGES) {
      if (age >= a && !t.sampled.has(a)) {
        t.sampled.add(a);
        const s = samples[a]!;
        s.curve.push(curve);
        s.ratio.push(Number.isFinite(ratio) ? ratio : 99);
        s.buyers.push(cumBuyers.size);
        s.net.push(cumBuy - cumSell);
        s.devShare.push(devShare);
        s.top1.push(conc.top1);
        s.top5.push(conc.top5);
        s.runup.push(runup);
      }
    }
    // Stage checks in gate order; record the furthest stage passed.
    let stage = 0;
    if (curve < 0.05 || curve > 0.6) {
      if (stage > t.maxStage) t.maxStage = stage;
      continue;
    }
    stage = 1;
    if (rqSol < 1 || rqSol > 60) {
      if (stage > t.maxStage) t.maxStage = stage;
      continue;
    }
    stage = 2;
    if (t.devSold) {
      if (stage > t.maxStage) t.maxStage = stage;
      continue;
    }
    stage = 3;
    if (devShare > 0.06) {
      if (stage > t.maxStage) t.maxStage = stage;
      continue;
    }
    stage = 4;
    if (ratio < 2 || cumBuyers.size < 6) {
      if (stage > t.maxStage) t.maxStage = stage;
      continue;
    }
    stage = 5;
    if (cumBuy - cumSell < 15) {
      if (stage > t.maxStage) t.maxStage = stage;
      continue;
    }
    stage = 6;
    if (t.createPrice <= 0 || last <= 0 || runup < 0.05 || runup > 1.5 || last < high * 0.9) {
      if (stage > t.maxStage) t.maxStage = stage;
      continue;
    }
    stage = 7;
    if (conc.top1 > 0.12 || conc.top5 > 0.28) {
      if (stage > t.maxStage) t.maxStage = stage;
      continue;
    }
    stage = 8;
    if (stage > t.maxStage) t.maxStage = stage;
  }
}

for (const t of tapes.values()) {
  const s = t.maxStage < 0 ? 0 : t.maxStage + 1;
  stageCount[Math.min(s, 9)]++;
}
console.log(`coins evaluated: ${tapes.size}`);
console.log('furthest stage reached (scalp band 12-48%):');
for (let i = 0; i < 10; i++) console.log(`  stage ${i} ${stageNames[i]}: ${stageCount[i]}`);
const q = (xs: number[], p: number): number => {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
for (const a of SAMPLE_AGES) {
  const s = samples[a]!;
  console.log(`--- at age ${a}s (n=${s.curve.length}) ---`);
  console.log(`  curvePct  p50 ${q(s.curve, 0.5).toFixed(3)} p90 ${q(s.curve, 0.9).toFixed(3)}`);
  console.log(`  ofiRatio  p50 ${q(s.ratio, 0.5).toFixed(2)} p90 ${q(s.ratio, 0.9).toFixed(2)}`);
  console.log(`  buyers    p50 ${q(s.buyers, 0.5)} p90 ${q(s.buyers, 0.9)}`);
  console.log(`  netSol30  p50 ${q(s.net, 0.5).toFixed(1)} p90 ${q(s.net, 0.9).toFixed(1)}`);
  console.log(`  devShare  p50 ${q(s.devShare, 0.5).toFixed(3)} p90 ${q(s.devShare, 0.9).toFixed(3)}`);
  console.log(`  top1      p50 ${q(s.top1, 0.5).toFixed(3)} p90 ${q(s.top1, 0.9).toFixed(3)}`);
  console.log(`  top5      p50 ${q(s.top5, 0.5).toFixed(3)} p90 ${q(s.top5, 0.9).toFixed(3)}`);
  console.log(`  runup     p50 ${q(s.runup, 0.5).toFixed(2)} p90 ${q(s.runup, 0.9).toFixed(2)}`);
}
