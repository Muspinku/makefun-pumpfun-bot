# Pump.fun 6H Paper Bot Sprint — make.fun entry

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Muspinku/makefun-pumpfun-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Muspinku/makefun-pumpfun-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for the **Pump.fun 6H Paper Bot Sprint**
(`pumpfun-replay/v2`, ranked by `net_pnl` on a fresh 6h replay window).
Paper money: 10 SOL. No shorts, no leverage. The grader runs `node main.ts`.

## Strategy

Two sleeves, both measured on the kit's dev window (24h, 2–3 Nov 2026,
128,058 events, 1,222 coins) — not assumed:

- **SCALP — selective early momentum.** A launch whose first slots already show
  broad, real buy flow (many distinct buyers, large net SOL inflow) gets one
  small 0.01 SOL buy, with fast exits (take-profit +50%, stop-loss −5%,
  trailing stop, 100-slot time limit). Buying every launch loses: the 2-slot
  fill latency means the entry price is already past the launch pump and the
  average coin then decays. This sleeve mostly exists to clear the minimum bar
  cheaply, not to make money.
- **RUNNER — young-runner rider.** A coin that reaches **45+ SOL of real
  reserves within its first ~500 slots AND is still climbing fast** (real SOL
  up ≥ 10 SOL in the last 50 slots) gets one 0.5 SOL buy, take-profit +80%,
  stop-loss −12%, wide trailing stop. Such coins either graduate (price
  ~2–2.7x the entry) or dump ~80%. A stalled high-reserve coin is a whale
  waiting to unwind in a single slot, far past any stop-loss — the growth
  filter is what keeps the losers out.
- **Probe pacer.** Opens tiny 0.01 SOL round trips on a pace toward 40 coins
  over 6h, so the run clears the minimum bar (≥ 20 coins with a round trip
  ≥ 0.01 SOL, max drawdown ≤ 50%) with margin even in a quiet final window.

Guardrails enforced in code: max 5 open positions, max order 100 bps of real
reserve (via the harness's `maxBuyLamports`), max 16 orders per batch,
at most 3 runner + 2 scalp positions open, total exposure capped at 1 SOL
of scalp + 0.5 SOL per runner.

## Determinism

Everything is a pure function of the batches the harness sends: no clock,
no randomness, no I/O, no network, no iteration over unordered keys.
Two independent runs on the same 63,370-line harness transcript produce
byte-identical action logs (63,369 replies, exit 0, no stderr), also
byte-identical to the in-process simulator's replies.

## Dev-window results (kit dev window; final window is new data — expect less)

| Check | Result |
| --- | --- |
| net_pnl (default params, single seed) | **+1.230357 SOL** |
| net_pnl without failed txs | +1.230967 SOL |
| net_pnl at 2x fees | +1.008531 SOL |
| fills / coins / round trips / wins | 192 / 91 / 96 / 15 |
| max drawdown | 0.0274 (2.7%, limit 50%) |
| rejected orders | 0 |
| minimum bar | 91 coins ≥ 0.01 SOL round trips (needs 20) |

Sweep across the 4 harness failure keys (robustness, not a sharp peak):

| runMinRqSol | runMinRqGrowthSol | runTakeProfit | mean net | worst | ex-best trip | ex-2-best |
| --- | --- | --- | --- | --- | --- | --- |
| 45 | 10 | 0.8 | **+1.236** | +1.230 | +0.817 | +0.416 |
| 45 | 8 | 0.8 | +1.174 | +1.106 | +0.755 | +0.355 |
| 40 | 10 | 0.8 | +0.989 | +0.988 | +0.571 | +0.173 |
| 50 | 10 | 0.8 | +0.850 | +0.844 | +0.431 | +0.013 |
| 40 | 8 | 0.8 | +0.807 | +0.807 | +0.389 | −0.009 |
| 35 | 10 | 0.8 | +0.663 | +0.661 | +0.244 | −0.154 |

The chosen defaults (45 / 10 / 0.8) sit in the middle of a broad positive
plateau (real reserves 40–50 SOL × growth 8–10 SOL), and stay positive even
without the two best round trips. Growth 12 SOL is negative at every reserve
level — waiting that long misses the entry — so the threshold stays at 10.

## How to backtest

The kit's `tools/` here are a local port of the pilot simulator (Docker does
not run in this VM); they read the kit dataset directly.

```sh
# defaults
node tools/backtest.ts <kit dir>
# with parameter overrides
node tools/backtest.ts <kit dir> '{"runMinRqSol":40}'
# sweep a grid (ranks by net PnL, also reports net without the best trip)
node tools/sweep.ts <kit dir> '{}' '{"runMinRqSol":[40,45,50],"runMinRqGrowthSol":[8,10],"runTakeProfit":[0.8]}' 12
```

`main.ts` is the graded entrypoint (`node main.ts`); the strategy lives in
`strategy.ts`; `vendor/makefun-bot.ts` is the kit's SDK shim, vendored byte
for byte.

## License

MIT — see [LICENSE](LICENSE).
