// Stress + time-split test for the v2 bot (merge spec §6 steps 4, 5, 7).
//
//   node tools/stress.ts <kit dir>
//
// 1. Time-split: the 24 h dev window is cut into 6 h blocks (the graded window
//    length); the bot runs on each block separately. Pass bar: net-positive in
//    a majority of blocks.
// 2. Mint subsamples: 20 copies, each a deterministic 80% subsample of the
//    dev universe (seeded PRNG, tool-only — the bot itself stays deterministic
//    and random-free). Pass bar: median > 0 and a minority of copies losing.
// 3. 3-best-coins attribution: net PnL without the 3 best round trips.
//    Pass bar: still > 0.
//
// The official `grade-local --stress` needs Docker (not available in this VM);
// this is the local-port equivalent, and the report says so plainly.

import { createStrategy, DEFAULT_PARAMS } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2]!;
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('pilot-pumpfun-replay', 'dev', ds.sha256));

const sol = (x: bigint) => Number(x) / 1e9;

function buildSubDataset(events: any[]): Dataset {
  const batches: { slot: number; events: any[] }[] = [];
  for (const e of events) {
    const tail = batches[batches.length - 1];
    if (tail !== undefined && tail.slot === e.slot) tail.events.push(e);
    else batches.push({ slot: e.slot, events: [e] });
  }
  return { sha256: ds.sha256, events, endSlot: events.length > 0 ? events[events.length - 1].slot : 0, batches };
}

function stats(r: ReturnType<typeof simulate>) {
  const trips = r.trips.map((t) => Number(t.pnl) / 1e9).sort((a, b) => b - a);
  const net = Number(r.netPnl) / 1e9;
  const wins = r.trips.filter((t) => t.pnl > 0n).length;
  const grossWin = trips.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const grossLoss = Math.abs(trips.filter((x) => x < 0).reduce((a, b) => a + b, 0));
  const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0;
  const ex3 = net - trips.slice(0, 3).reduce((a, b) => a + b, 0);
  return { net, fills: r.fills, coins: r.mints, trips: r.trips.length, wins, dd: r.maxDrawdown, pf, ex3 };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- 1. Time-split: 6 h blocks ----
const times = ds.events.map((e) => e.block_time).filter((t): t is number => t !== null);
let t0 = Infinity;
let t1 = -Infinity;
for (const t of times) {
  if (t < t0) t0 = t;
  if (t > t1) t1 = t;
}
const blockSecs = 21600;
const nBlocks = Math.ceil((t1 - t0 + 1) / blockSecs);
console.log(`== time-split: ${nBlocks} x 6h blocks from ${new Date(t0 * 1000).toISOString()} ==`);
const blockNets: number[] = [];
for (let b = 0; b < nBlocks; b++) {
  const lo = t0 + b * blockSecs;
  const hi = lo + blockSecs;
  const createdInBlock = new Set<string>();
  for (const e of ds.events) {
    if (e.event === 'CreateEvent' && e.block_time !== null && e.block_time >= lo && e.block_time < hi) createdInBlock.add(e.mint);
  }
  // Only mints created inside the block trade in it: a fresh 6 h window sees
  // fresh coins (a coin created earlier would need its CreateEvent, which lies
  // outside the block, to be aged correctly — out of scope for this split).
  const evs = ds.events.filter((e) => e.block_time !== null && e.block_time >= lo && e.block_time < hi && createdInBlock.has(e.mint));
  if (evs.length === 0) continue;
  const r = simulate(buildSubDataset(evs), hello, createStrategy(DEFAULT_PARAMS));
  const s = stats(r);
  blockNets.push(s.net);
  console.log(`block ${b} net ${s.net.toFixed(3)} fills ${s.fills} coins ${s.coins} trips ${s.trips} wins ${s.wins} dd ${s.dd.toFixed(3)} pf ${s.pf.toFixed(2)} ex3 ${s.ex3.toFixed(3)}`);
}
console.log(`blocks positive: ${blockNets.filter((n) => n > 0).length}/${blockNets.length}`);

// ---- 2. Mint subsamples: 20 x 80% ----
const mints: string[] = [];
{
  const seen = new Set<string>();
  for (const e of ds.events) if (e.event === 'CreateEvent' && !seen.has(e.mint)) {
    seen.add(e.mint);
    mints.push(e.mint);
  }
}
console.log(`== mint subsamples: 20 x 80% of ${mints.length} mints ==`);
const subNets: number[] = [];
const subEx3: number[] = [];
for (let k = 0; k < 20; k++) {
  const rnd = mulberry32(1000 + k);
  const keep = new Set<string>();
  for (const m of mints) if (rnd() < 0.8) keep.add(m);
  const evs = ds.events.filter((e) => keep.has(e.mint));
  const r = simulate(buildSubDataset(evs), hello, createStrategy(DEFAULT_PARAMS));
  const s = stats(r);
  subNets.push(s.net);
  subEx3.push(s.ex3);
  console.log(`copy ${k} net ${s.net.toFixed(3)} trips ${s.trips} wins ${s.wins} dd ${s.dd.toFixed(3)} pf ${s.pf.toFixed(2)} ex3 ${s.ex3.toFixed(3)}`);
}
const sorted = [...subNets].sort((a, b) => a - b);
const med = sorted[Math.floor(sorted.length / 2)]!;
const p10 = sorted[Math.floor(sorted.length * 0.1)]!;
const p90 = sorted[Math.floor(sorted.length * 0.9)]!;
console.log(`subsamples: median ${med.toFixed(3)} p10 ${p10.toFixed(3)} p90 ${p90.toFixed(3)} losing ${subNets.filter((n) => n <= 0).length}/20 ex3-positive ${subEx3.filter((n) => n > 0).length}/20`);

// ---- 3. Full dev window (reference) ----
const full = stats(simulate(ds, hello, createStrategy(DEFAULT_PARAMS)));
console.log(`full dev: net ${full.net.toFixed(3)} fills ${full.fills} coins ${full.coins} trips ${full.trips} wins ${full.wins} dd ${full.dd.toFixed(3)} pf ${full.pf.toFixed(2)} ex3 ${full.ex3.toFixed(3)}`);
console.log(`full-dev net ranks ${sorted.filter((n) => n < full.net).length + 1}/21 among subsample copies`);
