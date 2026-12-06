# makefun-token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/wolf-small/makefun-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/wolf-small/makefun-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token launch radar (v3, banded peer comps): ranks 198 protocols that record no token yet by an implied token value built from category × TVL-band peer comps — tokenized peers' mcap/TVL ratios winsorized to the global p10–p90 (then p25–p75 inside larger cells), blended geometric-mean/median, shrunk toward the global mean with weight n/(n+4), outliers excluded and listed — times damped seven-day growth, maturity and chain breadth. Every figure comes from the sealed DefiLlama snapshot; no name is special-cased. Token status is exhaustive (128 trading price the board, 342 records-no-token are ranked or excluded with a stated reason, 288 partial records are listed separately and never priced). Each row carries its peer cell's median and interquartile range, explicit flags (thin cell, wide IQR, young, sharp move, single chain), and a six-step farm plan in one of five TVL tiers, each tier with a one-line rationale and every step costed and timed. The dashboard is a static, offline page with a sortable/filterable board, a per-protocol detail view, peer-comp tables and outlier/status ledgers.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=fgexgqbt&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
