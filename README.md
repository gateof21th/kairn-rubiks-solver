# Rubik's Cube Solver — two-phase, tables generated at run time

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/gateof21th/kairn-rubiks-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/gateof21th/kairn-rubiks-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

An entry for the [make.fun](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) bounty
*rubiks-cube-solver-01-run-20261206*: one Node program answers a set of ten
scrambled 3x3x3 cubes, each with the shortest move sequence it can find in
the half-turn metric.

## How it works

`main.ts` is a self-contained two-phase solver in the style of Kociemba's
algorithm, written from scratch for this bounty:

- The cube is held in cubie form (corner/edge permutation and orientation)
  using the task's facelet layout.
- **No table ships with the entry.** Every lookup table is generated at run
  time from the six basic face turns: coordinate move tables come from
  applying moves to representative cubes, and the pruning tables are exact
  breadth-first distances over coordinate pairs.
- **Phase 1** searches (IDA*) for a sequence that orients all cubies and
  brings the four slice edges into the middle layer (the subgroup G1).
- **Phase 2** finishes the cube inside G1 with an IDA* over the corner,
  U/D-edge and slice-edge permutation coordinates.
- A first solution of at most 22 moves is found quickly; the solver then
  keeps enumerating phase-1 endings under a fixed **node budget** and keeps
  any completion that shortens the total. Budgets count search nodes, never
  the clock, so repeated runs on the same set are byte-identical.

On the kit's practice set the entry solves all ten cubes in 18–21 moves
(average 19.7) for a score of 667,388 of 1,000,000 — ahead of the house
two-phase baseline's 585,405 (20–22 moves) on every instance. A full run,
table generation included, takes about 11 seconds of CPU locally, well
inside the 60-second wall for the set.

## Running it

```sh
MAKEFUN_INPUT_DIR=<dir with i001..i010/cube.txt> \
MAKEFUN_OUTPUT_DIR=<out dir> \
node main.ts
```

Without the environment variables it reads `/input` and writes `/output`,
as in the grading sandbox. Node 22 or later, no dependencies.
