// Starward Cube Solver: an original two-phase (Kociemba-style) 3x3x3 solver, implemented from scratch.
//
// Reads every instance under the input directory (<id>/cube.txt, a 54-letter facelet string in
// Kociemba's U R F D L B order) and writes <output>/<id>/solution.txt with a space-separated move
// string in the half-turn metric. The search is budgeted purely by node/attempt counters (never by
// the wall clock, never by randomness), so two runs on the same set write byte-identical answers.
//
// Method: phase 1 brings the cube into the subgroup <U, D, R2, L2, F2, B2> (all orientations zero,
// slice edges in the slice) with IDA* over the (twist, flip, slice) coordinates; phase 2 solves the
// subgroup with IDA* over (corner permutation, U/D edge permutation, slice permutation). Many
// phase-1 solutions, at several depths, are tried on both the cube and its inverse, and the shortest
// total wins. All move/pruning tables are built from the cubie model at startup; nothing is loaded
// from outside this file.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Corners URF UFL ULB UBR DFR DLF DBL DRB, edges UR UF UL UB DR
// DF DL DB FR FL BL BR. A move number is face * 3 + power (0 quarter, 1 half,
// 2 counter-quarter); faces are U R F D L B = 0..5.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
function cornerMultiply(c, m) {
  const cp = new Array(8), co = new Array(8);
  for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = c.cp[from]; co[to] = (c.co[from] + m.co[to]) % 3; }
  c.cp = cp; c.co = co;
}
function edgeMultiply(c, m) {
  const ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = c.ep[from]; eo[to] = (c.eo[from] + m.eo[to]) % 2; }
  c.ep = ep; c.eo = eo;
}
function applyMove(c, move) {
  const face = BASIC[(move / 3) | 0];
  for (let k = 0; k <= move % 3; k++) { cornerMultiply(c, face); edgeMultiply(c, face); }
  return c;
}
function identityCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function inverseCube(c) {
  const inv = identityCube();
  for (let i = 0; i < 8; i++) inv.cp[c.cp[i]] = i;
  for (let i = 0; i < 8; i++) inv.co[i] = (3 - c.co[inv.cp[i]]) % 3;
  for (let i = 0; i < 12; i++) inv.ep[c.ep[i]] = i;
  for (let i = 0; i < 12; i++) inv.eo[i] = c.eo[inv.ep[i]];
  return inv;
}

// Facelet parsing (the net of the task's cube.txt: faces U R F D L B, nine facelets each).
const fIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityCube();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === s[CORNER_FACELET[i][(ori + 1) % 3]] && cc[2] === s[CORNER_FACELET[i][(ori + 2) % 3]]);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b), o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------------------
// Whole-cube rotations, used to conjugate the cube so the two-phase search
// can run with a different face pair as its phase-1 axis. A rotation is a
// signed permutation of the 3D axes; facelets are tracked by their 3D
// position and outward normal, colours are renamed by the same rotation so
// the centres land back in the standard places (that pair of operations is
// exactly conjugation of the cube state).
// ---------------------------------------------------------------------------
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]]; // U R F D L B
const FACE_UP = [[0, 0, -1], [0, 1, 0], [0, 1, 0], [0, 0, 1], [0, 1, 0], [0, 1, 0]];
const FACE_RIGHT = FACE_NORMAL.map((n, i) => {
  const u = FACE_UP[i];
  return [u[1] * n[2] - u[2] * n[1], u[2] * n[0] - u[0] * n[2], u[0] * n[1] - u[1] * n[0]];
});
function faceOfNormal(n) {
  for (let i = 0; i < 6; i++) if (FACE_NORMAL[i][0] === n[0] && FACE_NORMAL[i][1] === n[1] && FACE_NORMAL[i][2] === n[2]) return i;
  return -1;
}
const ROTATIONS = [
  { apply: (v) => v, inv: (v) => v },
  { apply: (v) => [v[0], v[2], -v[1]], inv: (v) => [v[0], -v[2], v[1]] },
  { apply: (v) => [-v[1], v[0], v[2]], inv: (v) => [v[1], -v[0], v[2]] },
];
function conjugateString(s, rot) {
  const out = new Array(54);
  for (let idx = 0; idx < 54; idx++) {
    const fi = (idx / 9) | 0, rem = idx % 9, row = (rem / 3) | 0, col = rem % 3;
    const n = FACE_NORMAL[fi], r = FACE_RIGHT[fi], u = FACE_UP[fi];
    const pos = [0, 1, 2].map((a) => n[a] + (col - 1) * r[a] + (1 - row) * u[a]);
    const nPos = rot.apply(pos), nNor = rot.apply(n);
    const tf = faceOfNormal(nNor);
    const tr = FACE_RIGHT[tf], tu = FACE_UP[tf];
    const d = [0, 1, 2].map((a) => nPos[a] - nNor[a]);
    const tcol = (d[0] * tr[0] + d[1] * tr[1] + d[2] * tr[2]) + 1;
    const trow = 1 - (d[0] * tu[0] + d[1] * tu[1] + d[2] * tu[2]);
    const letterFace = FACES.indexOf(s[idx]);
    out[tf * 9 + trow * 3 + tcol] = FACES[faceOfNormal(rot.apply(FACE_NORMAL[letterFace]))];
  }
  return out.join('');
}
function mapBackMoves(moves, rot) {
  // A solution of the conjugated cube R C R^-1 maps back to one of C by
  // sending each move's face through R^-1 (powers unchanged).
  return moves.map((m) => {
    const face = faceOfNormal(rot.inv(FACE_NORMAL[(m / 3) | 0]));
    return face * 3 + (m % 3);
  });
}

// ---------------------------------------------------------------------------
// Coordinates.
// ---------------------------------------------------------------------------
const Cnk = [];
for (let n = 0; n <= 12; n++) { Cnk.push([]); for (let k = 0; k <= 12; k++) Cnk[n].push(k === 0 ? 1 : n === 0 ? 0 : Cnk[n - 1][k - 1] + Cnk[n - 1][k]); }
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function twistEncode(co) { let v = 0; for (let i = 0; i < 7; i++) v = v * 3 + co[i]; return v; }
function twistDecode(v, co) { let sum = 0; for (let i = 6; i >= 0; i--) { co[i] = v % 3; sum += co[i]; v = (v / 3) | 0; } co[7] = (3 - (sum % 3)) % 3; }
function flipEncode(eo) { let v = 0; for (let i = 0; i < 11; i++) v = v * 2 + eo[i]; return v; }
function flipDecode(v, eo) { let sum = 0; for (let i = 10; i >= 0; i--) { eo[i] = v % 2; sum += eo[i]; v = (v / 2) | 0; } eo[11] = sum % 2; }
function sliceEncode(ep) {
  // Colex rank of the position set of the four slice edges (cubies 8..11).
  let rank = 0, t = 0;
  for (let pos = 0; pos < 12; pos++) if (ep[pos] >= 8) { t++; rank += Cnk[pos][t]; }
  return rank;
}
function sliceDecode(rank, ep) {
  // Fill ep with a representative: slice cubies 8..11 (in order) on the ranked positions, others 0..7 in order.
  const isSlice = new Array(12).fill(false);
  let r = rank;
  const chosen = [];
  for (let t = 4; t >= 1; t--) {
    let s = 11;
    while (Cnk[s][t] > r || chosen.includes(s)) s--;
    // ensure strictly decreasing picks
    while (chosen.length && s >= chosen[chosen.length - 1]) s--;
    while (Cnk[s][t] > r) s--;
    chosen.push(s); r -= Cnk[s][t];
  }
  for (const s of chosen) isSlice[s] = true;
  let a = 0, b = 8;
  for (let pos = 0; pos < 12; pos++) ep[pos] = isSlice[pos] ? b++ : a++;
}
function permEncode(p) {
  const n = p.length; let rank = 0;
  for (let i = 0; i < n; i++) { let cnt = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) cnt++; rank += cnt * FACT[n - 1 - i]; }
  return rank;
}
function permDecode(rank, n, p) {
  const avail = []; for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const idx = (rank / f) | 0; rank -= idx * f; p[i] = avail.splice(idx, 1)[0]; }
}

// ---------------------------------------------------------------------------
// Move tables (built once at startup from the cubie model).
// ---------------------------------------------------------------------------
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_PERM8 = 40320, N_PERM4 = 24;
const twistMove = new Uint16Array(N_TWIST * 18);
const flipMove = new Uint16Array(N_FLIP * 18);
const sliceMove = new Uint16Array(N_SLICE * 18);
const cornerMove = new Uint16Array(N_PERM8 * 18);
const udEdgeMove = new Uint16Array(N_PERM8 * 18);
const slicePermMove = new Uint16Array(N_PERM4 * 18);
const P2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U,U2,U', R2, F2, D,D2,D', L2, B2
const SLICE_GOAL = sliceEncode([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

function buildMoveTables() {
  const c = identityCube();
  const tmp = new Array(12);
  for (let t = 0; t < N_TWIST; t++) {
    twistDecode(t, c.co); c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    const base = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
    for (let m = 0; m < 18; m++) { const d = { cp: base.cp.slice(), co: base.co.slice(), ep: base.ep.slice(), eo: base.eo.slice() }; applyMove(d, m); twistMove[t * 18 + m] = twistEncode(d.co); }
  }
  for (let t = 0; t < N_FLIP; t++) {
    flipDecode(t, c.eo);
    const base = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: c.eo.slice() };
    for (let m = 0; m < 18; m++) { const d = { cp: base.cp.slice(), co: base.co.slice(), ep: base.ep.slice(), eo: base.eo.slice() }; applyMove(d, m); flipMove[t * 18 + m] = flipEncode(d.eo); }
  }
  for (let t = 0; t < N_SLICE; t++) {
    sliceDecode(t, tmp);
    const base = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: tmp.slice(), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    for (let m = 0; m < 18; m++) { const d = { cp: base.cp.slice(), co: base.co.slice(), ep: base.ep.slice(), eo: base.eo.slice() }; applyMove(d, m); sliceMove[t * 18 + m] = sliceEncode(d.ep); }
  }
  const p8 = new Array(8);
  for (let t = 0; t < N_PERM8; t++) {
    permDecode(t, 8, p8);
    const baseC = { cp: p8.slice(), co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    for (let m = 0; m < 18; m++) { const d = { cp: baseC.cp.slice(), co: baseC.co.slice(), ep: baseC.ep.slice(), eo: baseC.eo.slice() }; applyMove(d, m); cornerMove[t * 18 + m] = permEncode(d.cp); }
    const baseE = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: p8.concat([8, 9, 10, 11]), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    for (const m of P2_MOVES) { const d = { cp: baseE.cp.slice(), co: baseE.co.slice(), ep: baseE.ep.slice(), eo: baseE.eo.slice() }; applyMove(d, m); udEdgeMove[t * 18 + m] = permEncode(d.ep.slice(0, 8)); }
  }
  const p4 = new Array(4);
  for (let t = 0; t < N_PERM4; t++) {
    permDecode(t, 4, p4);
    const base = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7].concat(p4.map((v) => v + 8)), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    for (const m of P2_MOVES) { const d = { cp: base.cp.slice(), co: base.co.slice(), ep: base.ep.slice(), eo: base.eo.slice() }; applyMove(d, m); slicePermMove[t * 18 + m] = permEncode(d.ep.slice(8, 12).map((v) => v - 8)); }
  }
}

// Pruning tables: BFS distances over coordinate pairs.
function buildPrune(size, start, moves, step) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[start] = 0; queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur] + 1;
    for (const m of moves) {
      const nxt = step(cur, m);
      if (dist[nxt] === 255) { dist[nxt] = d; queue[tail++] = nxt; }
    }
  }
  return dist;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
let pruneTwistSlice, pruneFlipSlice, pruneCornerSlice, pruneEdgeSlice;
function buildPrunes() {
  pruneTwistSlice = buildPrune(N_TWIST * N_SLICE, 0 * N_SLICE + SLICE_GOAL, ALL_MOVES, (idx, m) => {
    const tw = (idx / N_SLICE) | 0, sl = idx % N_SLICE;
    return twistMove[tw * 18 + m] * N_SLICE + sliceMove[sl * 18 + m];
  });
  pruneFlipSlice = buildPrune(N_FLIP * N_SLICE, 0 * N_SLICE + SLICE_GOAL, ALL_MOVES, (idx, m) => {
    const fl = (idx / N_SLICE) | 0, sl = idx % N_SLICE;
    return flipMove[fl * 18 + m] * N_SLICE + sliceMove[sl * 18 + m];
  });
  pruneCornerSlice = buildPrune(N_PERM8 * N_PERM4, 0, P2_MOVES, (idx, m) => {
    const cp = (idx / N_PERM4) | 0, sp = idx % N_PERM4;
    return cornerMove[cp * 18 + m] * N_PERM4 + slicePermMove[sp * 18 + m];
  });
  pruneEdgeSlice = buildPrune(N_PERM8 * N_PERM4, 0, P2_MOVES, (idx, m) => {
    const ep = (idx / N_PERM4) | 0, sp = idx % N_PERM4;
    return udEdgeMove[ep * 18 + m] * N_PERM4 + slicePermMove[sp * 18 + m];
  });
}

// ---------------------------------------------------------------------------
// Search. Move-sequence hygiene: never turn the same face twice in a row, and
// among consecutive turns of one axis keep the faces in increasing order
// (opposite faces commute, so a canonical representative always exists).
// ---------------------------------------------------------------------------
const AXIS = [0, 1, 2, 0, 1, 2];
function moveAllowed(face, prevFace, prevAxis) {
  if (prevFace < 0) return true;
  if (face === prevFace) return false;
  if (AXIS[face] === prevAxis && face < prevFace) return false;
  return true;
}

function phase2Coords(c) {
  return {
    corn: permEncode(c.cp),
    ud: permEncode(c.ep.slice(0, 8)),
    sp: permEncode(c.ep.slice(8, 12).map((v) => v - 8)),
  };
}

const p2path = new Int32Array(24);
function dfsPhase2(corn, ud, sp, depth, prevFace, prevAxis, len, budget) {
  if (depth === 0) return corn === 0 && ud === 0 && sp === 0;
  if (budget.nodes-- <= 0) return false;
  const h = Math.max(pruneCornerSlice[corn * 24 + sp], pruneEdgeSlice[ud * 24 + sp]);
  if (h > depth) return false;
  for (const m of P2_MOVES) {
    const face = (m / 3) | 0;
    if (!moveAllowed(face, prevFace, prevAxis)) continue;
    p2path[len] = m;
    if (dfsPhase2(cornerMove[corn * 18 + m], udEdgeMove[ud * 18 + m], slicePermMove[sp * 18 + m], depth - 1, face, AXIS[face], len + 1, budget)) return true;
    if (budget.nodes <= 0) return false;
  }
  return false;
}
function solvePhase2(coords, maxDepth, budget) {
  const h = Math.max(pruneCornerSlice[coords.corn * 24 + coords.sp], pruneEdgeSlice[coords.ud * 24 + coords.sp]);
  for (let depth = h; depth <= maxDepth; depth++) {
    if (dfsPhase2(coords.corn, coords.ud, coords.sp, depth, -1, -1, 0, budget)) return Array.from(p2path.slice(0, depth));
    if (budget.nodes <= 0) return null;
  }
  return null;
}

const p1path = new Int32Array(16);
function dfsPhase1(tw, fl, sl, depth, prevFace, prevAxis, len, budget, onSolution) {
  // returns true when the caller should stop enumerating entirely
  if (budget.nodes-- <= 0) return true;
  if (tw === 0 && fl === 0 && sl === SLICE_GOAL) {
    if (depth === 0) { onSolution(Array.from(p1path.slice(0, len))); return budget.stop; }
    return false; // reached early: a shorter representative is handled by an earlier round
  }
  if (depth === 0) return false;
  const h = Math.max(pruneTwistSlice[tw * N_SLICE + sl], pruneFlipSlice[fl * N_SLICE + sl]);
  if (h > depth) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (!moveAllowed(face, prevFace, prevAxis)) continue;
    p1path[len] = m;
    if (dfsPhase1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth - 1, face, AXIS[face], len + 1, budget, onSolution)) return true;
    if (budget.nodes <= 0) return true;
  }
  return false;
}

function simplifyMoves(moves) {
  const stack = [];
  for (const m of moves) {
    const face = (m / 3) | 0, turns = (m % 3) + 1;
    const top = stack[stack.length - 1];
    if (top !== undefined && ((top / 3) | 0) === face) {
      const sum = ((top % 3) + 1 + turns) % 4;
      stack.pop();
      if (sum !== 0) stack.push(face * 3 + (sum - 1));
    } else stack.push(m);
  }
  return stack;
}
function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    out.push(((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : m % 3 === 0 ? 2 : 0));
  }
  return out;
}

// One two-phase pass over one cubie cube; `budget` is shared across passes.
function twoPhasePass(cube, state) {
  const tw = twistEncode(cube.co), fl = flipEncode(cube.eo), sl = sliceEncode(cube.ep);
  const h0 = Math.max(pruneTwistSlice[tw * N_SLICE + sl], pruneFlipSlice[fl * N_SLICE + sl]);
  for (let len1 = h0; len1 <= 13; len1++) {
    if (state.best && len1 + 1 >= state.best.length) break;
    if (state.attempts >= state.attemptCap) break;
    const budget = { nodes: state.nodeBudget, stop: false };
    let solsThisRound = 0;
    dfsPhase1(tw, fl, sl, len1, -1, -1, 0, budget, (sol1) => {
      solsThisRound++;
      if (solsThisRound > state.solPerRound) { budget.stop = true; return; }
      state.attempts++;
      const after = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
      for (const m of sol1) applyMove(after, m);
      const coords = phase2Coords(after);
      const limit = state.best ? state.best.length - 1 - len1 : 19;
      const p2cap = Math.min(budget.nodes, 2000000);
      const p2budget = { nodes: p2cap };
      const sol2 = solvePhase2(coords, Math.max(limit, 0), p2budget);
      budget.nodes -= p2cap - p2budget.nodes; // charge phase-2 work to the round budget
      if (sol2) {
        const total = simplifyMoves(sol1.concat(sol2));
        if (!state.best || total.length < state.best.length) state.best = total;
        if (state.best && len1 + 1 >= state.best.length) budget.stop = true;
      }
      if (state.attempts >= state.attemptCap) budget.stop = true;
    });
    state.nodeBudget = budget.nodes;
    if (state.nodeBudget <= 0) break;
  }
}

function solveCube(cube) {
  if (isSolved(cube)) return [];
  // Passes with generous but fixed work budgets (counters only, so the result
  // is deterministic): the cube under each of the three phase-1 axis choices
  // (via whole-cube rotation conjugation), then the inverse cube, whose
  // solutions invert back. Each pass only hunts for totals shorter than the
  // best found so far.
  let best = null;
  const facelets = toFacelets(cube);
  for (let r = 0; r < ROTATIONS.length; r++) {
    const rot = ROTATIONS[r];
    const variant = r === 0 ? cube : fromFacelets(conjugateString(facelets, rot));
    if (!variant) continue;
    const state = { best, attempts: 0, attemptCap: 2000, solPerRound: 250, nodeBudget: 60000000 };
    twoPhasePass(variant, state);
    if (state.best && state.best !== best) {
      const total = r === 0 ? simplifyMoves(state.best) : simplifyMoves(mapBackMoves(state.best, rot));
      if (!best || total.length < best.length) best = total;
    }
    if (best && best.length <= 16) return best;
  }
  const invState = { best, attempts: 0, attemptCap: 2000, solPerRound: 250, nodeBudget: 60000000 };
  twoPhasePass(inverseCube(cube), invState);
  if (invState.best && invState.best !== best) {
    const total = simplifyMoves(invertMoves(invState.best));
    if (!best || total.length < best.length) best = total;
  }
  return best ?? [];
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------
buildMoveTables();
buildPrunes();
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(text);
  const solution = cube ? solveCube(cube) : [];
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), solution.map(moveName).join(' ') + '\n');
}
