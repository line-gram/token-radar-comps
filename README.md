# token-radar-comps

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/line-gram/token-radar-comps/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/line-gram/token-radar-comps/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Radar (model comps-1): 220 pre-token protocols from a sealed DefiLlama snapshot, ranked by implied value. Each protocol is priced from the market — the median market-cap / TVL of the tokenised protocols in its own category — then adjusted by its 7-day TVL growth, how long it has run with no token, and how many chains it runs on. No protocol name is special-cased. Every row carries a concrete farm plan with costs and times, and the dashboard is sortable, filterable and has a detail view for each protocol.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=0dq6epwb&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
