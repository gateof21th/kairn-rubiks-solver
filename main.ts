// rubiks-cube-solver: a two-phase (Kociemba-style) 3x3x3 solver written from
// scratch for the make.fun rubiks-cube-solver-01 bounty.
//
// Design notes
// ------------
// * The cube is held in cubie form (corner/edge permutation + orientation),
//   using the facelet layout the task defines (faces U, R, F, D, L, B, nine
//   facelets each, Kociemba's corner/edge numbering).
// * Every lookup table is generated at run time from the six basic face
//   turns: coordinate move tables by applying moves to representative cubes,
//   and pruning tables by breadth-first search from the solved state. Nothing
//   is shipped but this file, so the repository stays far below the size cap.
// * Phase 1 searches (IDA*) for a sequence that orients every cubie and puts
//   the four slice edges into the middle layer (the subgroup G1). Phase 2
//   then only needs the ten G1-preserving moves and finishes the cube with
//   its own IDA* over permutation coordinates.
// * After a first solution (at most 22 moves) is found, the search keeps
//   going under a fixed node budget: it enumerates further phase-1 endings
//   and tries to complete each one in fewer total moves than the best so
//   far. All budgets count search nodes, never the clock, so two runs of
//   the program on the same set produce byte-identical output.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// The six basic quarter turns, in the task's cubie convention: applying a
// turn t to a cube c gives, for every position i,
//   cp[i] = c.cp[t.cp[i]],  co[i] = (c.co[t.cp[i]] + t.co[i]) mod 3,
//   ep[i] = c.ep[t.ep[i]],  eo[i] = (c.eo[t.ep[i]] + t.eo[i]) mod 2.
// Corners are numbered URF UFL ULB UBR DFR DLF DBL DRB, edges
// UR UF UL UB DR DF DL DB FR FL BL BR.
// ---------------------------------------------------------------------------
const BASIC = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const FACES = 'URFDLB';
// Moves are numbered face * 3 + power, power 0 = quarter, 1 = half, 2 =
// counter-quarter (the task's numbering). CUBIE_MOVE[m] is that move as a
// cubie transform, built by repeating the basic turn.
const CUBIE_MOVE = [];
{
  for (let m = 0; m < 18; m++) {
    const basic = BASIC[(m / 3) | 0];
    let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
    let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k <= m % 3; k++) {
      const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
      for (let i = 0; i < 8; i++) { ncp[i] = cp[basic.cp[i]]; nco[i] = (co[basic.cp[i]] + basic.co[i]) % 3; }
      for (let i = 0; i < 12; i++) { nep[i] = ep[basic.ep[i]]; neo[i] = (eo[basic.ep[i]] + basic.eo[i]) % 2; }
      cp = ncp; co = nco; ep = nep; eo = neo;
    }
    CUBIE_MOVE.push({ cp, co, ep, eo });
  }
}

// Apply cubie move mv to a state {cp, co, ep, eo}; returns a fresh state.
function applyMove(st, mv) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = st.cp[mv.cp[i]]; co[i] = (st.co[mv.cp[i]] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = st.ep[mv.ep[i]]; eo[i] = (st.eo[mv.ep[i]] + mv.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Facelet string -> cubie state. Facelet index of face X, sticker n (1..9)
// is 9 * (position of X in 'URFDLB') + n - 1. The corner/edge facelet tables
// below are the task's layout: for each cubie position, the facelets it
// shows, the U/D (resp. primary) facelet first.
// ---------------------------------------------------------------------------
const fi = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fi('U', 9), fi('R', 1), fi('F', 3)], [fi('U', 7), fi('F', 1), fi('L', 3)],
  [fi('U', 1), fi('L', 1), fi('B', 3)], [fi('U', 3), fi('B', 1), fi('R', 3)],
  [fi('D', 3), fi('F', 9), fi('R', 7)], [fi('D', 1), fi('L', 9), fi('F', 7)],
  [fi('D', 7), fi('B', 9), fi('L', 7)], [fi('D', 9), fi('R', 9), fi('B', 7)],
];
const EDGE_FACELET = [
  [fi('U', 6), fi('R', 2)], [fi('U', 8), fi('F', 2)], [fi('U', 4), fi('L', 2)], [fi('U', 2), fi('B', 2)],
  [fi('D', 6), fi('R', 8)], [fi('D', 2), fi('F', 8)], [fi('D', 4), fi('L', 8)], [fi('D', 8), fi('B', 8)],
  [fi('F', 6), fi('R', 4)], [fi('F', 4), fi('L', 6)], [fi('B', 6), fi('L', 4)], [fi('B', 4), fi('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const c0 = s[CORNER_FACELET[i][ori]];
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    cp[i] = CORNER_COLOR.findIndex((cc) => cc[0] === c0 && cc[1] === c1 && cc[2] === c2);
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    if (j >= 0) { ep[i] = j; eo[i] = 0; }
    else { ep[i] = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); eo[i] = 1; }
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. Each coordinate packs one aspect of the cubie state into a
// small integer so moves on it can be tabulated.
//   twist: corner orientation, base 3 over the first seven corners (0..2186)
//   flip:  edge orientation, base 2 over the first eleven edges (0..2047)
//   slice: which four edge positions hold the slice edges FR FL BL BR,
//          a 4-of-12 combination index (0..494); the solved value is 494.
//   cperm / eperm / sperm (phase 2): Lehmer ranks of the corner permutation,
//          the eight U/D-edge permutation and the slice-edge permutation.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const COMB = [];
for (let n = 0; n <= 12; n++) {
  COMB.push([]);
  for (let k = 0; k <= 12; k++) {
    COMB[n][k] = (k < 0 || k > n) ? 0 : (k === 0 || k === n) ? 1 : COMB[n - 1][k - 1] + COMB[n - 1][k];
  }
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return COMB[pos[0]][1] + COMB[pos[1]][2] + COMB[pos[2]][3] + COMB[pos[3]][4];
}
function permRank(p) {
  const n = p.length;
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) s++;
    rank += s * FACT[n - 1 - i];
  }
  return rank;
}
function permUnrank(rank, n) {
  // Factorial number system: rank = sum_i d[i] * (n-1-i)! with
  // 0 <= d[i] <= n-1-i; the permutation picks the d[i]-th remaining value.
  const d = new Array(n).fill(0);
  let r = rank;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    d[i] = (r / f) | 0;
    r -= d[i] * f;
  }
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = pool[d[i]];
    pool.splice(d[i], 1);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Representative states: one concrete cube per coordinate value, used to
// tabulate how each move changes each coordinate.
// ---------------------------------------------------------------------------
const ID_CP = [0, 1, 2, 3, 4, 5, 6, 7];
const ID_EP = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const Z8 = [0, 0, 0, 0, 0, 0, 0, 0];
const Z12 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

function twistState(t) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return { cp: ID_CP.slice(), co, ep: ID_EP.slice(), eo: Z12.slice() };
}
function flipState(f) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (f >> (10 - i)) & 1; sum += eo[i]; }
  eo[11] = sum % 2;
  return { cp: ID_CP.slice(), co: Z8.slice(), ep: ID_EP.slice(), eo };
}
function slicePositions(s) {
  // Invert sliceOf: the four positions, ascending.
  const pos = new Array(4);
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (COMB[p + 1][k] <= rem) p++;
    pos[k - 1] = p;
    rem -= COMB[p][k];
  }
  return pos;
}
function sliceState(s) {
  const pos = slicePositions(s);
  const ep = new Array(12);
  let sliceCubie = 8, otherCubie = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) ep[i] = sliceCubie++;
    else ep[i] = otherCubie++;
  }
  return { cp: ID_CP.slice(), co: Z8.slice(), ep, eo: Z12.slice() };
}

// ---------------------------------------------------------------------------
// Coordinate move tables. TWIST_MOVE[t * 18 + m] is the twist coordinate of
// the representative twist-t cube after move m, and likewise for the rest.
// Phase 2 uses only the ten moves that keep the cube inside G1.
// ---------------------------------------------------------------------------
const P2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const TWIST_MOVE = new Uint16Array(2187 * 18);
const FLIP_MOVE = new Uint16Array(2048 * 18);
const SLICE_MOVE = new Uint16Array(495 * 18);
const CPERM_MOVE = new Uint16Array(40320 * 10);
const EPERM_MOVE = new Uint16Array(40320 * 10);
const SPERM_MOVE = new Uint8Array(24 * 10);

function buildMoveTables() {
  for (let t = 0; t < 2187; t++) {
    const st = twistState(t);
    for (let m = 0; m < 18; m++) TWIST_MOVE[t * 18 + m] = twistOf(applyMove(st, CUBIE_MOVE[m]).co);
  }
  for (let f = 0; f < 2048; f++) {
    const st = flipState(f);
    for (let m = 0; m < 18; m++) FLIP_MOVE[f * 18 + m] = flipOf(applyMove(st, CUBIE_MOVE[m]).eo);
  }
  for (let s = 0; s < 495; s++) {
    const st = sliceState(s);
    for (let m = 0; m < 18; m++) SLICE_MOVE[s * 18 + m] = sliceOf(applyMove(st, CUBIE_MOVE[m]).ep);
  }
  for (let c = 0; c < 40320; c++) {
    const st = { cp: permUnrank(c, 8), co: Z8.slice(), ep: ID_EP.slice(), eo: Z12.slice() };
    for (let j = 0; j < 10; j++) CPERM_MOVE[c * 10 + j] = permRank(applyMove(st, CUBIE_MOVE[P2_MOVES[j]]).cp);
  }
  for (let e = 0; e < 40320; e++) {
    const ep = permUnrank(e, 8).concat([8, 9, 10, 11]);
    const st = { cp: ID_CP.slice(), co: Z8.slice(), ep, eo: Z12.slice() };
    for (let j = 0; j < 10; j++) {
      const nep = applyMove(st, CUBIE_MOVE[P2_MOVES[j]]).ep;
      EPERM_MOVE[e * 10 + j] = permRank(nep.slice(0, 8));
    }
  }
  for (let sp = 0; sp < 24; sp++) {
    const ep = ID_EP.slice(0, 8).concat(permUnrank(sp, 4).map((x) => x + 8));
    const st = { cp: ID_CP.slice(), co: Z8.slice(), ep, eo: Z12.slice() };
    for (let j = 0; j < 10; j++) {
      const nep = applyMove(st, CUBIE_MOVE[P2_MOVES[j]]).ep;
      SPERM_MOVE[sp * 10 + j] = permRank(nep.slice(8).map((x) => x - 8));
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables by breadth-first search from the solved state. Each entry
// is the exact minimum number of moves needed to fix the coordinate pair it
// is keyed on, so the maximum of the two tables in play is an admissible
// heuristic for the search.
//   PRUNE_TS[(twist, slice)] and PRUNE_FS[(flip, slice)]  -- phase 1
//   PRUNE_CS[(cperm, sperm)] and PRUNE_ES[(eperm, sperm)] -- phase 2
// ---------------------------------------------------------------------------
// Breadth-first search over a product of two coordinates whose move tables
// are independent: dist[(a, b)] is the exact distance of the pair, an
// admissible bound for the whole cube. Written with direct table indexing
// (no per-step closures) because it runs over millions of states.
function bfsPair(moveA, sizeA, moveB, sizeB, startA, startB, moveCount, strideA) {
  const size = sizeA * sizeB;
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  const start = startA * sizeB + startB;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const idx = queue[head++];
    const a = (idx / sizeB) | 0;
    const b = idx - a * sizeB;
    const d = dist[idx] + 1;
    const rowA = a * strideA;
    const rowB = b * 18; // phase-1 tables share the 18-move slice table
    for (let m = 0; m < moveCount; m++) {
      const nidx = moveA[rowA + m] * sizeB + moveB[rowB + m];
      if (dist[nidx] === 255) {
        dist[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  return dist;
}

let PRUNE_TS, PRUNE_FS, PRUNE_CS, PRUNE_ES;
function buildPruneTables() {
  PRUNE_TS = bfsPair(TWIST_MOVE, 2187, SLICE_MOVE, 495, 0, 494, 18, 18);
  PRUNE_FS = bfsPair(FLIP_MOVE, 2048, SLICE_MOVE, 495, 0, 494, 18, 18);
  // Phase-2 tables: both coordinates step through the 10 G1 moves; the
  // shared slice-permutation table has stride 10, so run a dedicated loop.
  PRUNE_CS = bfsPair10(CPERM_MOVE, 40320, SPERM_MOVE);
  PRUNE_ES = bfsPair10(EPERM_MOVE, 40320, SPERM_MOVE);
}
function bfsPair10(moveA, sizeA, moveB) {
  const sizeB = 24;
  const size = sizeA * sizeB;
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const a = (idx / sizeB) | 0;
    const b = idx - a * sizeB;
    const d = dist[idx] + 1;
    const rowA = a * 10;
    const rowB = b * 10;
    for (let m = 0; m < 10; m++) {
      const nidx = moveA[rowA + m] * sizeB + moveB[rowB + m];
      if (dist[nidx] === 255) {
        dist[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  return dist;
}

// ---------------------------------------------------------------------------
// Search. Phase 1 walks the (twist, flip, slice) coordinates with the pair
// pruning tables; every time it reaches the G1 subgroup (orientations done,
// slice edges home) the position is replayed on the cubie cube and phase 2
// finishes it with an IDA* over the permutation coordinates.
//
// Stage A finds a first solution of at most 22 moves. Stage B then spends a
// fixed node budget (never the clock) enumerating more phase-1 endings and
// keeping any completion that beats the best total length so far.
// ---------------------------------------------------------------------------
const IMPROVE_BUDGET = 2500000; // search nodes per cube in stage B
const faceOf = (m) => (m / 3) | 0;
// Consecutive moves on one face merge, and moves on the same axis commute,
// so a canonical order (lower face first on each axis) loses no solution.
function moveAllowed(face, lastFace) {
  if (lastFace < 0) return true;
  if (face === lastFace) return false;
  if (face % 3 === lastFace % 3 && face < lastFace) return false;
  return true;
}

let rootState = null;
let bestLen = 99;
let bestMoves = null;
let currentLimit = 0; // endpoints may complete to at most this total length
let nodesLeft = 0;
let aborted = false;
let stopFirst = false;
let foundFirst = false;
const path1 = new Int32Array(24);
const path2 = new Int32Array(24);
let sol2Len = -1;

function dfs2(cperm, eperm, sperm, depthLeft, lastFace, done) {
  if (cperm === 0 && eperm === 0 && sperm === 0) { sol2Len = done; return true; }
  if (depthLeft === 0) return false;
  if (nodesLeft-- <= 0) { aborted = true; return false; }
  const h = Math.max(PRUNE_CS[cperm * 24 + sperm], PRUNE_ES[eperm * 24 + sperm]);
  if (h > depthLeft) return false;
  for (let j = 0; j < 10; j++) {
    const m = P2_MOVES[j];
    const f = faceOf(m);
    if (!moveAllowed(f, lastFace)) continue;
    path2[done] = m;
    if (dfs2(CPERM_MOVE[cperm * 10 + j], EPERM_MOVE[eperm * 10 + j],
             SPERM_MOVE[sperm * 10 + j], depthLeft - 1, f, done + 1)) return true;
    if (aborted) return false;
  }
  return false;
}

function ida2(cperm, eperm, sperm, lb, limit, lastFace) {
  for (let d = lb; d <= limit; d++) {
    sol2Len = -1;
    if (dfs2(cperm, eperm, sperm, d, lastFace, 0)) {
      return Array.from(path2.slice(0, sol2Len));
    }
    if (aborted) return null;
  }
  return null;
}

// Called when a phase-1 prefix of length d1 lands in G1.
function endpoint(d1) {
  let st = rootState;
  for (let i = 0; i < d1; i++) st = applyMove(st, CUBIE_MOVE[path1[i]]);
  const cperm = permRank(st.cp);
  const eperm = permRank(st.ep.slice(0, 8));
  const sperm = permRank(st.ep.slice(8).map((x) => x - 8));
  const lb2 = Math.max(PRUNE_CS[cperm * 24 + sperm], PRUNE_ES[eperm * 24 + sperm]);
  if (d1 + lb2 > currentLimit) return;
  const lastFace = d1 > 0 ? faceOf(path1[d1 - 1]) : -1;
  const sol2 = ida2(cperm, eperm, sperm, lb2, currentLimit - d1, lastFace);
  if (sol2 !== null) {
    bestLen = d1 + sol2.length;
    bestMoves = Array.from(path1.slice(0, d1)).concat(sol2);
    currentLimit = bestLen - 1;
    if (stopFirst) foundFirst = true;
  }
}

function dfs1(twist, flip, slice, depthLeft, lastFace, done) {
  if (aborted || foundFirst) return;
  if (depthLeft === 0) {
    if (twist === 0 && flip === 0 && slice === 494) endpoint(done);
    return;
  }
  if (nodesLeft-- <= 0) { aborted = true; return; }
  for (let m = 0; m < 18; m++) {
    const f = faceOf(m);
    if (!moveAllowed(f, lastFace)) continue;
    const nt = TWIST_MOVE[twist * 18 + m];
    const nf = FLIP_MOVE[flip * 18 + m];
    const ns = SLICE_MOVE[slice * 18 + m];
    const h = Math.max(PRUNE_TS[nt * 495 + ns], PRUNE_FS[nf * 495 + ns]);
    if (h > depthLeft - 1) continue;
    path1[done] = m;
    dfs1(nt, nf, ns, depthLeft - 1, f, done + 1);
    if (aborted || foundFirst) return;
  }
}

function solveCube(facelets) {
  rootState = fromFacelets(facelets);
  const twist = twistOf(rootState.co);
  const flip = flipOf(rootState.eo);
  const slice = sliceOf(rootState.ep);
  const lb1 = Math.max(PRUNE_TS[twist * 495 + slice], PRUNE_FS[flip * 495 + slice]);
  bestLen = 99;
  bestMoves = null;

  // Stage A: first solution with total length at most 22. One pass over
  // phase-1 depths with the completion limit fixed at 22 (the endpoint
  // handler reads currentLimit), stopping at the first solution found.
  stopFirst = true;
  foundFirst = false;
  aborted = false;
  nodesLeft = 60000000;
  currentLimit = 22;
  for (let d1 = lb1; d1 <= 22 && !foundFirst && !aborted; d1++) {
    dfs1(twist, flip, slice, d1, -1, 0);
  }
  if (bestMoves === null) {
    // Should not happen (a two-phase solution of at most 22 always exists
    // for these instances), but never leave an instance unanswered: widen
    // the cap and search again without the stage-A node guard.
    aborted = false;
    nodesLeft = Number.MAX_SAFE_INTEGER;
    for (let total = 23; total <= 26 && !foundFirst; total++) {
      currentLimit = total;
      for (let d1 = lb1; d1 <= total && !foundFirst; d1++) {
        dfs1(twist, flip, slice, d1, -1, 0);
      }
    }
  }

  // Stage B: spend the node budget looking for shorter completions.
  if (bestMoves !== null && bestLen > 17) {
    stopFirst = false;
    foundFirst = false; // stage A's flag must not gate this stage's search
    aborted = false;
    nodesLeft = IMPROVE_BUDGET;
    currentLimit = bestLen - 1;
    for (let d1 = lb1; d1 <= currentLimit && !aborted; d1++) {
      dfs1(twist, flip, slice, d1, -1, 0);
      if (bestLen <= 17) break;
    }
  }
  return bestMoves ?? [];
}

// ---------------------------------------------------------------------------
// Main: build the tables once, then answer every instance in the set.
// ---------------------------------------------------------------------------
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

buildMoveTables();
buildPruneTables();

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
