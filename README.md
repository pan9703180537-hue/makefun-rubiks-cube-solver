# makefun-rubiks-cube-solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/pan9703180537-hue/makefun-rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/pan9703180537-hue/makefun-rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

An original two-phase (Kociemba-style) 3x3x3 Rubik's Cube solver, written from scratch in a single `main.ts`. Phase 1 brings each cube into the <U, D, R2, L2, F2, B2> subgroup with IDA* over the (twist, flip, slice) coordinates; phase 2 solves the subgroup with IDA* over (corner permutation, U/D edge permutation, slice permutation). Many phase-1 solutions at several depths are tried, on the cube, on its whole-cube rotations (all three phase-1 axis choices) and on its inverse, and the shortest total wins. The search is budgeted by node/attempt counters only — never by the wall clock — so two runs on the same set write byte-identical answers. On the kit's practice set it scores 673,201 of 1,000,000 (house two-phase baseline: 585,405), averaging 19.7 moves per cube in about 6.5 s for the whole set of ten.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<input dir> MAKEFUN_OUTPUT_DIR=out node main.ts
```

With no environment variables it reads `/input/<id>/cube.txt` and writes `/output/<id>/solution.txt`, one instance per folder (i001…i010).

---

<sub>Entered on [make.fun](https://make.fun/?ref=w1xgqbsc&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
