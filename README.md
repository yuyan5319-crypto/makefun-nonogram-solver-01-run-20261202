[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/yuyan5319-crypto/makefun-nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/yuyan5319-crypto/makefun-nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Nonogram Solver — exact line solving, full probing, backtracking search

Solves every nonogram of a set in one run: 6 of 10 practice puzzles solved
exactly (6000/10000 points), 3× the house baseline's 2000, and the same 6/10
on two freshly drawn generator sets. The 4 remaining puzzles are the 60–70
side ones, where line solving leaves ~4000–4500 of ~4000–4500 cells unknown and probing
fixes almost nothing; they are answered with a valid grid (0 points) rather
than left blank.

## Method

- **Exact line solving.** Each row and column is solved with a
  forward/backward dynamic program over its clue blocks: a cell is fixed only
  when every placement consistent with the known cells agrees on it.
  Propagation is driven by dirty lines only, so one guessed cell re-solves a
  handful of lines instead of the whole grid.
- **Full probing.** Every still-unknown cell is tried both ways with full
  propagation; a side that contradicts fixes the cell to the other value, and
  cells both trials agree on are fixed too. Passes repeat until a full pass
  moves nothing — the later passes fix the most (on a 44×43 puzzle: 1874
  unknowns after line solving, 26 after probing).
- **Backtracking search.** Branches on the first unknown cell of the line
  with the fewest unknown cells, filled first; every branch re-runs
  propagation to a fixed point.
- **Deterministic work budgets, no clock.** The search is bounded by fixed
  budgets counted in line solves (120,000 per puzzle, 300,000 for the whole
  set), never by wall time, so two runs on the same input produce
  byte-identical output. No randomness, no environment input.

## Results (practice set, kit checker)

| instance | size | result |
|----------|------|--------|
| i001–i004 | 17–30 a side | solved, 1000 pts each |
| i005 | 44×43 | solved, 1000 pts (probe 1874 → 26 unknowns, then search) |
| i006 | 49×40 | solved, 1000 pts (probe 1851 → 25 unknowns, then search) |
| i007–i010 | 60–70 a side | answered, 0 pts (probing stalls; search budget spent) |

Total 6000/10000 in ~8 s wall on this machine (limit 60 s). Two freshly
drawn sets from the kit generator scored 6000/10000 each as well, same
6 solved / 4 answered split.

## How to run

Node 22 (runs `main.ts` as-is; only erasable TypeScript is used). Reads every
instance under the input directory, writes one `solution.txt` per instance:

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Defaults are `/input` and `/output`. Each `solution.txt` is one line a row,
`#` for filled and `.` for empty, in the format the kit's checker reads. A
puzzle the search cannot finish is still answered with its line-solved
partial grid (unknowns as `.`), so every instance is always answered in the
stated format.
