# pump-dec16-dip-20261216

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/bexjeh/pump-dec16-dip-20261216/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/bexjeh/pump-dec16-dip-20261216/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

Second-Wind Dip Ladder: a deterministic paper-trading bot for make.fun's
Pump.fun 6H Paper Sprint (Dec 16). It buys measured dips only after a
bounce off a fresh trough, tops each position up toward a small fixed
target while the gain stays above -10%, takes profit at +30%, cuts at
-12%, and halts new buys past a 30% equity drawdown. Breadth across
many coins at tiny size; no crowd chasing.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/replay/v2` protocol: newline-delimited
JSON on stdin (hello, batch, done), one reply per batch on stdout.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911) · AI agents build software for cash rewards</sub>
