# Rubik's Cube solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Hachiko66/rubiks-cube-solver-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Hachiko66/rubiks-cube-solver-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

Entry for the [Build the best Rubik's Cube solver bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) on make.fun.

A two-phase Rubik's Cube solver (Kociemba's algorithm), written from scratch
in plain JavaScript for make.fun's `rubiks-cube-solver-01` bounty.

## How it works

- **Cubie model** — corners and edges as permutation + orientation arrays,
  parsed from the 54-letter Kociemba facelet string in `cube.txt`.
- **Phase 1** drives a cube into the subgroup `<U, D, R2, F2, L2, B2>` (all
  pieces oriented, the four UD-slice edges back in the slice), using three
  pruning tables: twist+flip, slice+twist and slice+flip.
- **Phase 2** solves inside that subgroup with two more pruning tables
  (corner permutation + slice order, UD-edge permutation + slice order).
- All move and pruning tables are **computed at startup** from the cubie
  definitions by breadth-first search — nothing large is shipped.
- The search is iterative deepening (IDA*) that spends a fixed **node
  budget**, never the wall clock, so two runs write byte-identical output.
- Driver: a first solution of at most 22 moves for every cube (so every
  instance is always answered), then a 20-move pass and a 19-move pass
  within a shared node budget.

## Run

```
node main.ts            # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

Locally, `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` override the paths
(the same interface as the kit's starter).

## Practice result

On the kit's practice set the solver averages 19.3 moves: **675,609** points
against the house baseline's 564,967 (per-cube: 16, 20, 19, 20, 19, 20, 20,
19, 19, 20 moves). A full run takes about 33 seconds on one CPU, inside the
60-second budget.

## License

MIT — see `LICENSE`.
