// Rubik's Cube solver for make.fun's rubiks-cube-solver-01 (29 Nov 2026).
// SPDX-License-Identifier: MIT
//
// A two-phase solver in the style of Herbert Kociemba's algorithm, written from
// scratch in this session: a cubie model (corner/edge permutation + orientation),
// coordinates for the two phases, move and pruning tables computed at startup
// from those definitions, and an iterative-deepening search that spends a fixed
// NODE budget (never the wall clock), so two runs write byte-identical output.
//
// Phase 1 drives a cube into the subgroup G1 = <U, D, R2, F2, L2, B2> (all
// corners and edges oriented, the four UD-slice edges back in the slice).
// Phase 2 solves inside G1, where only U, D and half turns of the other faces
// are allowed. Both phases are IDA* over compact coordinates with pruning
// tables built by breadth-first search at startup.
//
// Scoring rewards short solutions (par is scramble length - 2, 14..16), so
// after a first solution of at most 22 moves the search keeps looking for
// shorter ones until its node budget is spent; every cube is always answered,
// falling back to the first solution found.
//
// Node 22, plain JavaScript (erasable-TS file), no dependencies, no network,
// no clock, no reads outside /input and this program's own directory.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ moves
// Faces in Kociemba order; move m = face * 3 + power, power 0 = quarter turn
// clockwise as seen looking at the face, 1 = half turn, 2 = counter-quarter.
const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++)
  for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);

// The six face turns as cubie moves. For a turn, cp[i] is the corner that moves
// INTO slot i, co[i] the twist added there; ep/eo likewise for the edges.
// Corners: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edges:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//          8 FR, 9 FL, 10 BL, 11 BR.
const TURNS = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Apply one quarter turn of face f (0..5) to cubie arrays in place, using
// shared scratch arrays so table building allocates nothing per turn.
const _ocp = new Array(8), _oco = new Array(8), _oep = new Array(12), _oeo = new Array(12);
function quarterTurn(cp, co, ep, eo, f) {
  const t = TURNS[f];
  for (let i = 0; i < 8; i++) { _ocp[i] = cp[i]; _oco[i] = co[i]; }
  for (let i = 0; i < 12; i++) { _oep[i] = ep[i]; _oeo[i] = eo[i]; }
  for (let i = 0; i < 8; i++) { cp[i] = _ocp[t.cp[i]]; co[i] = (_oco[t.cp[i]] + t.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = _oep[t.ep[i]]; eo[i] = (_oeo[t.ep[i]] + t.eo[i]) % 2; }
}

// ------------------------------------------------------------------ facelets
// Kociemba facelet order: faces U, R, F, D, L, B, nine facelets each, row by
// row as seen from outside (U up for the side faces). The three facelets of
// each corner slot and the two of each edge slot, in colour order.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into cubie arrays. Returns null when the
// string names no reachable cube (bad centres, duplicate or missing cubies).
function parseCube(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const key = s[CORNER_FACELET[i][ori]] + s[CORNER_FACELET[i][(ori + 1) % 3]] + s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(key);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b), o = 0;
    if (j < 0) { j = EDGE_COLOR.indexOf(b + a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ------------------------------------------------------------------ combinatorics
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) { r *= n - i; r /= i + 1; }
  return r;
}

// Lehmer code of a permutation of 0..n-1 (values are distinct, in 0..n-1).
function lehmerEncode(a) {
  const n = a.length;
  let v = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    v = v * (n - i) + c;
  }
  return v;
}

// Inverse Lehmer code: the permutation of 0..n-1 with the given code, written
// into out[0..n-1] in order (no allocation: a bitmask tracks used values).
function lehmerDecode(v, n, out) {
  let used = 0;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (v / f) | 0;
    v -= k * f;
    let c = -1, j = 0;
    for (j = 0; j < n; j++) {
      if ((used >> j) & 1) continue;
      if (++c === k) break;
    }
    out[i] = j;
    used |= 1 << j;
  }
  return out;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Combinadic: the combination index of a sorted list of k slots chosen from n
// (colex order: sum of C(slot_i, i+1)).
function combEncode(slots) {
  let v = 0;
  for (let i = 0; i < slots.length; i++) v += binom(slots[i], i + 1);
  return v;
}

// Inverse combinadic: the sorted list of k slots with the given index.
function combDecode(v, k, n, out) {
  let x = v, top = n - 1;
  for (let i = k - 1; i >= 0; i--) {
    while (binom(top, i + 1) > x) top--;
    out[i] = top;
    x -= binom(top, i + 1);
    top--;
  }
  return out;
}

// ------------------------------------------------------------------ coordinates
// Phase 1: twist (corner orientation, 3^7 = 2187), flip (edge orientation,
// 2^11 = 2048) and the UD-slice coordinate (which 4 of the 12 edge slots hold
// a slice edge, C(12,4) = 495, times the order of those 4 edges, 4! = 24,
// giving 11880 values). Phase 2 (inside G1): corner permutation (8!),
// permutation of the 8 UD edges among the UD slots (8!), and the order of the
// 4 slice edges in the slice slots (4!). All are plain functions of the cubie
// arrays, so every table below is built from them, never shipped.

// --- twist ---
function encodeTwist(co) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
}
function decodeTwist(v, co) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { co[i] = v % 3; v = (v / 3) | 0; parity += co[i]; }
  co[7] = (3 - (parity % 3)) % 3;
}

// --- flip ---
function encodeFlip(eo) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
}
function decodeFlip(v, eo) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = v % 2; v = (v / 2) | 0; parity += eo[i]; }
  eo[11] = (2 - (parity % 2)) % 2;
}

// --- slice coordinate: value = sliceSet * 24 + sliceOrder ---
// The set part is the combinadic of the slice edges' slots counted from the
// END of the slot list, so the solved cube (slice edges in the last four
// slots) has sliceSet 0 and the pruning tables can be grown from 0.
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE_SET = 495, N_SLICE = 11880;
function encodeSlice(ep) {
  const slots = [], vals = [];
  for (let j = 0; j < 12; j++) if (ep[j] >= 8) { slots.push(j); vals.push(ep[j] - 8); }
  const rev = slots.map((j) => 11 - j).sort((a, b) => a - b);
  return combEncode(rev) * 24 + lehmerEncode(vals);
}
function decodeSlice(v, ep) {
  const rev = combDecode((v / 24) | 0, 4, 12, new Array(4));
  const slots = rev.map((r) => 11 - r).sort((a, b) => a - b);
  const vals = lehmerDecode(v % 24, 4, new Array(4));
  let k = 0;
  for (let j = 0; j < 12; j++) ep[j] = -1;
  for (let i = 0; i < 4; i++) ep[slots[i]] = vals[i] + 8;
  for (let j = 0; j < 12; j++) if (ep[j] === -1) ep[j] = k++;
}

// --- phase 2: corner permutation (40320), UD-edge permutation (40320) ---
const N_CP = 40320, N_UD = 40320, N_SPERM = 24;
function encodeCornerPerm(cp) { return lehmerEncode(cp); }
function decodeCornerPerm(v, cp) { lehmerDecode(v, 8, cp); }
function encodeUDEdge(ep) { return lehmerEncode(ep.slice(0, 8)); }
function decodeUDEdge(v, ep) {
  lehmerDecode(v, 8, ep);
  for (let j = 8; j < 12; j++) ep[j] = j;
}
function encodeSlicePerm(ep) {
  return lehmerEncode([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
}
function decodeSlicePerm(v, ep) {
  const vals = lehmerDecode(v, 4, new Array(4));
  for (let j = 0; j < 8; j++) ep[j] = j;
  for (let i = 0; i < 4; i++) ep[8 + i] = vals[i] + 8;
}

// A scratch cube state, reused by every table builder.
function freshState() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
           ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function identityState(st) {
  for (let i = 0; i < 8; i++) { st.cp[i] = i; st.co[i] = 0; }
  for (let i = 0; i < 12; i++) { st.ep[i] = i; st.eo[i] = 0; }
}
// Apply move m (face*3+power) to a state.
function applyMove(st, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(st.cp, st.co, st.ep, st.eo, f);
}

// Build a move table: table[coord * nMoves + mi] = coord after move moves[mi].
// decode(v, st) sets the state for coordinate value v; encode(st) reads it back.
// For the 18 phase-1 moves the table is filled face by face (three quarter
// turns in a row give the three powers, a fourth restores the decoded state);
// other move lists are applied one at a time from a fresh decode.
function buildMoveTable(size, moves, decode, encode) {
  const table = new Int32Array(size * moves.length);
  const st = freshState();
  const sequential = moves.length === 18;
  for (let v = 0; v < size; v++) {
    if (sequential) {
      identityState(st);
      decode(v, st);
      for (let f = 0; f < 6; f++) {
        for (let p = 0; p < 3; p++) {
          quarterTurn(st.cp, st.co, st.ep, st.eo, f);
          table[v * 18 + f * 3 + p] = encode(st);
        }
        quarterTurn(st.cp, st.co, st.ep, st.eo, f);
      }
    } else {
      for (let mi = 0; mi < moves.length; mi++) {
        identityState(st);
        decode(v, st);
        applyMove(st, moves[mi]);
        table[v * moves.length + mi] = encode(st);
      }
    }
  }
  return table;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
// Phase 2 moves only: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const MOVE2_INDEX = new Int8Array(18).fill(-1);
for (let i = 0; i < MOVES2.length; i++) MOVE2_INDEX[MOVES2[i]] = i;

// ------------------------------------------------------------------ tables
const T = {};
function initTables() {
  if (T.ready) return;
  T.twistMove = buildMoveTable(N_TWIST, ALL_MOVES,
    (v, st) => decodeTwist(v, st.co), (st) => encodeTwist(st.co));
  T.flipMove = buildMoveTable(N_FLIP, ALL_MOVES,
    (v, st) => decodeFlip(v, st.eo), (st) => encodeFlip(st.eo));
  T.sliceMove = buildMoveTable(N_SLICE, ALL_MOVES,
    (v, st) => decodeSlice(v, st.ep), (st) => encodeSlice(st.ep));
  T.cornerMove = buildMoveTable(N_CP, MOVES2,
    (v, st) => decodeCornerPerm(v, st.cp), (st) => encodeCornerPerm(st.cp));
  T.udMove = buildMoveTable(N_UD, MOVES2,
    (v, st) => decodeUDEdge(v, st.ep), (st) => encodeUDEdge(st.ep));
  T.slicePermMove = buildMoveTable(N_SPERM, MOVES2,
    (v, st) => decodeSlicePerm(v, st.ep), (st) => encodeSlicePerm(st.ep));

  // The slice-set move table (which slots hold a slice edge after a move),
  // derived from the full slice table: the set after a move does not depend
  // on the order of the slice edges, so the entry with order 0 suffices.
  T.sliceSetMove = new Int32Array(N_SLICE_SET * 18);
  for (let sl = 0; sl < N_SLICE_SET; sl++)
    for (let m = 0; m < 18; m++)
      T.sliceSetMove[sl * 18 + m] = (T.sliceMove[sl * 24 * 18 + m] / 24) | 0;

  // Pruning tables by breadth-first search from the solved coordinate.
  // twistFlip: exact phase-1 distance ignoring the slice (2187 * 2048).
  T.twistFlip = prunePair(N_TWIST, N_FLIP, 18, T.twistMove, T.flipMove);
  // sliceTwist / sliceFlip: exact phase-1 distance ignoring one orientation.
  T.sliceTwist = prunePair(N_TWIST, N_SLICE_SET, 18, T.twistMove, T.sliceSetMove);
  T.sliceFlip = prunePair(N_FLIP, N_SLICE_SET, 18, T.flipMove, T.sliceSetMove);
  // Phase 2: (corner permutation, slice order) and (UD-edge permutation,
  // slice order); each already carries the parity information.
  T.cornerSlice = prunePair(N_CP, N_SPERM, 10, T.cornerMove, T.slicePermMove);
  T.edgeSlice = prunePair(N_UD, N_SPERM, 10, T.udMove, T.slicePermMove);
  // Tracking tables used to carry the phase-2 coordinates through phase 1
  // (18 moves): the corner permutation and the three UD-edge pieces.
  T.cornerMove18 = buildMoveTable(N_CP, ALL_MOVES,
    (v, st) => decodeCornerPerm(v, st.cp), (st) => encodeCornerPerm(st.cp));
  T.urToUlMove = buildMoveTable(N_SUB3, ALL_MOVES,
    (v, st) => decodeEdgeSubset(v, 0, 2, st.ep), (st) => encodeEdgeSubset(st.ep, 0, 2));
  T.ubToDfMove = buildMoveTable(N_SUB3, ALL_MOVES,
    (v, st) => decodeEdgeSubset(v, 3, 5, st.ep), (st) => encodeEdgeSubset(st.ep, 3, 5));
  T.dlToDbMove = buildMoveTable(N_SUB2, ALL_MOVES,
    (v, st) => decodeEdgeSubset(v, 6, 7, st.ep), (st) => encodeEdgeSubset(st.ep, 6, 7));
  T.ready = true;
}

// Breadth-first search over a pair coordinate (a, b), indexed a * nB + b:
// table[i] is the fewest moves from (0, 0) to i (255 = unreachable, which
// never happens for these coordinates). moveA/moveB are the two coordinates'
// move tables, each indexed [coord * nMoves + mi]. One pass visits every
// state once, and the transition math is inline so there is no call per edge.
function prunePair(nA, nB, nMoves, moveA, moveB) {
  const size = nA * nB;
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  table[0] = 0;
  queue[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const i = queue[head++];
    const a = (i / nB) | 0, b = i % nB;
    const d = table[i] + 1;
    const baseA = a * nMoves, baseB = b * nMoves;
    for (let mi = 0; mi < nMoves; mi++) {
      const j = moveA[baseA + mi] * nB + moveB[baseB + mi];
      if (table[j] === 255) { table[j] = d; queue[tail++] = j; }
    }
  }
  return table;
}

// Moves allowed after a move of face `last` (6 = start): never the same face
// twice running, and opposite faces only in the order U then D, R then L,
// F then B. Phase 1 lists move numbers, phase 2 lists indices into MOVES2.
const NEXT1 = [], NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  const a1 = [], a2 = [];
  for (let f = 0; f < 6; f++) {
    if (last !== 6 && (f === last || f === last - 3)) continue;
    for (let p = 0; p < 3; p++) a1.push(f * 3 + p);
  }
  for (let mi = 0; mi < MOVES2.length; mi++) {
    const f = (MOVES2[mi] / 3) | 0;
    if (last !== 6 && (f === last || f === last - 3)) continue;
    a2.push(mi);
  }
  NEXT1.push(Int8Array.from(a1));
  NEXT2.push(Int8Array.from(a2));
}

// ------------------------------------------------------------------ phase-1 tracking
// To start phase 2 after a phase-1 prefix, the search needs the corner
// permutation and the UD-edge permutation of the cube the prefix leaves. The
// corner permutation is tracked through phase 1 with its own 18-move table.
// The UD edges are tracked in three small pieces (edges 0..2, 3..5 and 6..7
// among the 12 slots), which combine into the UD-edge permutation once the
// cube is in G1, where edges 0..7 sit exactly in the UD slots.
const N_SUB3 = 1320, N_SUB2 = 132;

function encodeEdgeSubset(ep, lo, hi) {
  const n = hi - lo + 1;
  const slots = [], vals = [];
  for (let j = 0; j < 12; j++) if (ep[j] >= lo && ep[j] <= hi) { slots.push(j); vals.push(ep[j] - lo); }
  return combEncode(slots) * FACT[n] + lehmerEncode(vals);
}
function decodeEdgeSubset(v, lo, hi, ep) {
  const n = hi - lo + 1;
  const slots = combDecode((v / FACT[n]) | 0, n, 12, new Array(n));
  const vals = lehmerDecode(v % FACT[n], n, new Array(n));
  for (let j = 0; j < 12; j++) ep[j] = -1;
  for (let i = 0; i < n; i++) ep[slots[i]] = vals[i] + lo;
  let k = 0;
  for (let j = 0; j < 12; j++) {
    if (ep[j] !== -1) continue;
    while (k >= lo && k <= hi) k++;
    ep[j] = k++;
  }
}
// Same decode but leaving the untracked slots at -1, for merging pieces.
function decodeEdgeSubsetSparse(v, lo, hi, ep) {
  const n = hi - lo + 1;
  const slots = combDecode((v / FACT[n]) | 0, n, 12, new Array(n));
  const vals = lehmerDecode(v % FACT[n], n, new Array(n));
  for (let j = 0; j < 12; j++) ep[j] = -1;
  for (let i = 0; i < n; i++) ep[slots[i]] = vals[i] + lo;
}

// ------------------------------------------------------------------ search
// Two-phase IDA*: phase 1 enumerates prefixes that reach G1 (twist, flip and
// slice all solved) in increasing length; for each prefix, phase 2 searches
// inside G1 for the rest. The search counts nodes, never the clock, and stops
// when its node budget is spent, keeping the shortest solution found so far.
//
// solveCube(cube, {maxLength, nodes, first}):
//   maxLength - only solutions of at most this many moves are accepted.
//   nodes     - node budget for this call (phase-1 + phase-2 nodes together).
//   first     - stop at the first solution instead of looking for shorter ones.
// Returns {moves, nodes}: moves is null when nothing fit in the budget.
function solveCube(cube, { maxLength = 22, nodes = Infinity, first = false } = {}) {
  initTables();
  const flip0 = encodeFlip(cube.eo);
  const twist0 = encodeTwist(cube.co);
  const slice0 = encodeSlice(cube.ep);
  const cp0 = encodeCornerPerm(cube.cp);
  const ur0 = encodeEdgeSubset(cube.ep, 0, 2);
  const ub0 = encodeEdgeSubset(cube.ep, 3, 5);
  const dl0 = encodeEdgeSubset(cube.ep, 6, 7);

  const path = new Int8Array(40);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  // Local aliases for the hot loop (property lookups on T would cost per node).
  const flipMove = T.flipMove, twistMove = T.twistMove, sliceMove = T.sliceMove;
  const sliceSetMove = T.sliceSetMove;
  const twistFlipP = T.twistFlip, sliceFlipP = T.sliceFlip, sliceTwistP = T.sliceTwist;
  const cornerMove = T.cornerMove, udMove = T.udMove, slicePermMove = T.slicePermMove;
  const cornerSliceP = T.cornerSlice, edgeSliceP = T.edgeSlice;
  const cornerMove18 = T.cornerMove18;
  const urToUlMove = T.urToUlMove, ubToDfMove = T.ubToDfMove, dlToDbMove = T.dlToDbMove;

  // Phase-1 distance: the best of the three pair tables (exact distances
  // ignoring the third coordinate). twistFlip is checked first: it alone
  // prunes many branches without the other two lookups.
  const dist1of = (flip, twist, sliceSet, togo) => {
    const a = twistFlipP[twist * N_FLIP + flip];
    if (a > togo) return a;
    const b = sliceFlipP[flip * N_SLICE_SET + sliceSet];
    if (b > togo) return b;
    const c = sliceTwistP[twist * N_SLICE_SET + sliceSet];
    return a > b ? (a > c ? a : c) : (b > c ? b : c);
  };
  // Phase-2 distance from the three phase-2 coordinates.
  const dist2of = (cp, ud, sp) => {
    const a = cornerSliceP[cp * N_SPERM + sp];
    const b = edgeSliceP[ud * N_SPERM + sp];
    return a > b ? a : b;
  };

  // Replay a phase-1 prefix (path[0..d1)) through the tracking tables to get
  // the phase-2 start coordinates, then search phase 2 for the rest.
  const epA = new Array(12), epB = new Array(12), epC = new Array(12);
  function startPhase2(d1) {
    let cp = cp0, ur = ur0, ub = ub0, dl = dl0, slice = slice0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      cp = cornerMove18[cp * 18 + m];
      ur = urToUlMove[ur * 18 + m];
      ub = ubToDfMove[ub * 18 + m];
      dl = dlToDbMove[dl * 18 + m];
      slice = sliceMove[slice * 18 + m];
    }
    const sp = slice % N_SPERM;
    decodeEdgeSubsetSparse(ur, 0, 2, epA);
    decodeEdgeSubsetSparse(ub, 3, 5, epB);
    decodeEdgeSubsetSparse(dl, 6, 7, epC);
    const ud8 = new Array(8);
    for (let j = 0; j < 8; j++) ud8[j] = epA[j] !== -1 ? epA[j] : epB[j] !== -1 ? epB[j] : epC[j];
    const ud = lehmerEncode(ud8);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2of(cp, ud, sp);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, cp, ud, sp, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase2(depth, togo, cp, ud, sp, last) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2of(cp, ud, sp) === 0;
    if (dist2of(cp, ud, sp) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const mi = next[k];
      path[depth] = MOVES2[mi];
      if (phase2(depth + 1, togo - 1,
          cornerMove[cp * 10 + mi], udMove[ud * 10 + mi],
          slicePermMove[sp * 10 + mi], (MOVES2[mi] / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  // Phase 1 tracks only the slice SET (which slots hold a slice edge), not
  // the full slice coordinate: the heuristic and the G1 test need only the
  // set, and startPhase2 replays the prefix to recover the full coordinate.
  // That saves one move-table lookup per child.
  function phase1(depth, togo, flip, twist, sliceSet, last) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      // In G1 when all three phase-1 coordinates are solved. Skip prefixes
      // ending in a phase-2 move: the same full solution is found from the
      // shorter prefix that stops before that move (canonical decomposition).
      if (dist1of(flip, twist, sliceSet, 0) === 0 &&
          (depth === 0 || MOVE2_INDEX[path[depth - 1]] === -1)) startPhase2(depth);
      return;
    }
    if (dist1of(flip, twist, sliceSet, togo) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        flipMove[flip * 18 + m], twistMove[twist * 18 + m],
        sliceSetMove[sliceSet * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++)
    phase1(0, d1, flip0, twist0, (slice0 / N_SPERM) | 0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ------------------------------------------------------------------ driver
// Node budgets (work, never wall time, so the run is deterministic). The
// passes below all stop at the FIRST solution of their target length: a pass
// that keeps searching after finding one would burn its budget re-exploring
// deep phase-1 depths for a still shorter solution, which the next pass does
// more cheaply at its own tighter bound.
//   ROUND1_CAP - first solution of at most 22 moves, per cube (cheap).
//   PASS20_CAP - per-cube cap for the 20-move pass (the workhorse: 20 moves
//                is about 650 points at par 15).
//   PASS19_CAP - per-cube cap for the 19-move pass (about 700 points).
//   GLOBAL_NODES - total improvement nodes across the whole set; leftover
//                  budget rolls to the later cubes.
const ROUND1_CAP = 3000000;
const PASS20_CAP = 20000000;
const PASS19_CAP = 35000000;
const GLOBAL_NODES = 260000000;

function solveAll(cubes) {
  initTables();
  const best = new Array(cubes.length).fill(null);
  let remaining = GLOBAL_NODES;

  // Round 1: a first solution for every cube, so every instance is answered
  // even if the improvement budget runs out. Escalate the length bound if a
  // cube ever fails at 22 (never seen in practice, but never leave one blank).
  for (let i = 0; i < cubes.length; i++) {
    let r = solveCube(cubes[i], { maxLength: 22, first: true, nodes: ROUND1_CAP });
    if (r.moves === null) r = solveCube(cubes[i], { maxLength: 24, first: true, nodes: 10000000 });
    if (r.moves === null) r = solveCube(cubes[i], { maxLength: 26, first: true, nodes: 20000000 });
    if (r.moves !== null) best[i] = r.moves;
  }

  // Pass 1: a solution of at most 20 moves for every cube.
  for (let i = 0; i < cubes.length; i++) {
    if (remaining <= 0) break;
    if (best[i] === null) continue;
    const cap = Math.min(PASS20_CAP, remaining);
    const r = solveCube(cubes[i], { maxLength: 20, first: true, nodes: cap });
    remaining -= r.nodes;
    if (r.moves !== null && r.moves.length < best[i].length) best[i] = r.moves;
  }

  // Pass 2: a solution of at most 19 moves for every cube that can still
  // gain from one (a solution under 15 moves is already at or under any
  // possible par, so there is nothing left to gain there).
  for (let i = 0; i < cubes.length; i++) {
    if (remaining <= 0) break;
    if (best[i] === null || best[i].length <= 14) continue;
    const cap = Math.min(PASS19_CAP, remaining);
    const r = solveCube(cubes[i], { maxLength: 19, first: true, nodes: cap });
    remaining -= r.nodes;
    if (r.moves !== null && r.moves.length < best[i].length) best[i] = r.moves;
  }
  return best;
}

// ------------------------------------------------------------------ main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(I).sort();
const cubes = [];
for (const id of ids) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  cubes.push(parseCube(text));
}
const solutions = solveAll(cubes);
for (let i = 0; i < ids.length; i++) {
  mkdirSync(join(O, ids[i]), { recursive: true });
  const moves = solutions[i] ?? [];
  writeFileSync(join(O, ids[i], 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
