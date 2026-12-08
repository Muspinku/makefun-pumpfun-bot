# Pump.fun 6H Paper Bot Sprint — make.fun entry

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Muspinku/makefun-pumpfun-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Muspinku/makefun-pumpfun-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for the **Pump.fun 6H Paper Bot Sprint**
(`pumpfun-replay/v2`, ranked by `net_pnl` on a fresh 6h replay window).
Paper money: 10 SOL. No shorts, no leverage. The grader runs `node main.ts`.

## Strategy

Two sleeves, both measured on the kit's dev window (24h, 2–3 Nov 2026,
128,058 events, 1,222 coins) — not assumed. All numbers below are per
**6h window** (the graded window), not per 24h:

- **SCALP — selective early momentum.** A launch whose first slots already show
  broad, real buy flow (many distinct buyers, large net SOL inflow) gets one
  small 0.01 SOL buy, with fast exits (take-profit +50%, stop-loss −5%,
  trailing stop, 100-slot time limit). Buying every launch loses: the 2-slot
  fill latency means the entry price is already past the launch pump and the
  average coin then decays. This sleeve mostly exists to clear the minimum bar
  cheaply, not to make money.
- **RUNNER — young-runner rider.** A coin that reaches **40+ SOL of real
  reserves within its first ~500 slots AND is still climbing fast** (real SOL
  up ≥ 10 SOL in the last 50 slots) gets one 0.5 SOL buy, take-profit +80%,
  stop-loss −12%, wide trailing stop. Such coins either graduate (price
  ~2–2.7x the entry) or dump ~80%. A stalled high-reserve coin is a whale
  waiting to unwind in a single slot, far past any stop-loss — the growth
  filter is what keeps the losers out. The runner is where the money is: the
  scalp stake is only 0.01 SOL (the harness caps each buy at 1% of real
  reserves, so a young coin cannot take more).
- **Probe pacer.** Opens tiny 0.01 SOL round trips on a pace toward 40 coins
  over 6h, so the run clears the minimum bar (≥ 20 coins with a round trip
  ≥ 0.01 SOL, max drawdown ≤ 50%) with margin even in a quiet final window.
- **End of window (minute 355).** No new entries after 21,300 s from the
  first batch, and every open position is liquidated then, so the final
  `net_pnl` is realised, not stuck in open positions.

Guardrails enforced in code: max 5 open positions, max order 100 bps of real
reserve (via the harness's `maxBuyLamports`), max 16 orders per batch,
at most 2 runner + 1 scalp positions open, total exposure capped at 1 SOL
of scalp + 0.5 SOL per runner.

## Why v1, not the playbook merge

A championship-playbook merge (late entry at 25 s+, dev/concentration gates,
looser exits) was built, tested and **rejected by the data**:

- Playbook-strict (age 25–180 s): ~zero strategy trades — 0/1,222 coins pass
  the full gate over 24 h. Net −0.010…−0.086 SOL per 6h block, **0/4 blocks
  positive**.
- Hybrid (age 5 s, same gates): worse, −0.050 SOL on the first 6h block.
  A 5 s entry buys the spike top; the proven edge is the rise in the first
  ~2 s.
- v1 early-burst sniper (this bot): net positive in **4/4 6h blocks** and
  **16/20 mint subsamples**. The playbook's age floor kills exactly the edge
  the data proves.

The playbook protections that survive here are the ones v1 already had:
Mark-to-Bid valuation, determinism by construction, the probe pacer, zero
dependencies. The vendor SDK shim is vendored byte for byte and untouched.

## Determinism

Everything is a pure function of the batches the harness sends: no clock,
no randomness, no I/O, no network, no iteration over unordered keys.
Two full local backtests (with `--trips`) produce byte-identical output.
The official `grade-local` needs Docker, which does not run in this VM, so
it was **not** run and its numbers are not claimed here; the local port
(`tools/`) is the test evidence instead.

## Dev-window results (6h graded window; final window is new data — expect less)

| Check | Result |
| --- | --- |
| net_pnl (default params) | **+0.328087 SOL** |
| net_pnl without failed txs | +0.328087 SOL |
| net_pnl at 2x fees | +0.286097 SOL |
| fills / coins / round trips / wins | 84 / 40 / 42 / 6 |
| max drawdown | 0.0070 (0.7%, limit 50%) |
| rejected orders | 0 |
| minimum bar | 40 coins ≥ 0.01 SOL round trips (needs 20) |
| profit factor | 9.62 |

Time-split (the 24h dev window cut into 4 × 6h blocks): **+0.328, +0.199,
+0.422, +0.028 — 4/4 positive.** Mint subsamples (20 × 80% of the 1,222
coins): median **+0.332**, p10 −0.028, p90 +0.339, **4/20 losing**
(the losing copies are the ones whose subsample excluded the big winner).

Sensitivity (±15% per main parameter, mean over 4 failure keys): all stay
net-positive — minNetSol, takeProfit, stopLoss, maxHold, runMinRqGrowthSol,
minBuyers, and runMinRqSol at the default 40 (band 34–46). `runMinRqSol`
has a cliff at 48 on the dev window (the big winner enters at 46–48 SOL
of real reserves), so the default is 40, not the dev-optimal 45, to keep
the ±15% band below the cliff.

**Known weaknesses (reported plainly, not hidden):**

- Net PnL without the 3 best round trips is negative in every block. The
  profit is concentrated in the runner sleeve's big wins — that is the
  payoff profile of a momentum sniper, not a single lucky coin (winners
  occur in every 6h block), but if the final window has no big winner the
  bot loses roughly the probe cost (~0.02 SOL).
- Block 3 is thin: +0.028 SOL, profit factor 1.09. The other blocks are
  +0.199…+0.422 with profit factors 1.88–9.62.

## How to backtest

The kit's `tools/` here are a local port of the pilot simulator (Docker does
not run in this VM); they read the kit dataset directly.

```sh
# defaults (6h window, EOW at minute 355)
node tools/backtest.ts <kit dir>
# with parameter overrides
node tools/backtest.ts <kit dir> '{"runMinRqSol":45}'
# sweep a grid (ranks by net PnL, also reports net without the best trip)
node tools/sweep.ts <kit dir> '{}' '{"runMinRqSol":[34,40,46],"runMinRqGrowthSol":[8.5,10,11.5]}' 12
# time-split + mint-subsample stress (blocks, median/p10/p90, ex-3-best)
node tools/stress.ts <kit dir>
# gate funnel diagnostic (which gate stage rejects each coin)
node tools/diag.ts <kit dir>
```

`main.ts` is the graded entrypoint (`node main.ts`); the strategy lives in
`strategy.ts`; `vendor/makefun-bot.ts` is the kit's SDK shim, vendored byte
for byte.

## License

MIT — see [LICENSE](LICENSE).
