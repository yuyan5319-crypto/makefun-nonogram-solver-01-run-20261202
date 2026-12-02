// Nonogram solver — exact line solving + probing + backtracking search.
//
// Method:
//   1. Line solving: for every row/column, a forward/backward dynamic program
//      over the clue blocks finds which cells are filled or empty in *every*
//      placement consistent with the cells already known, and fixes the cells
//      that agree in all placements. Applied to a fixed point, driven by dirty
//      lines only: a cell that changes dirties just the line crossing it, so a
//      propagation after one guessed cell re-solves a handful of lines, not all.
//   2. Probing: every still-unknown cell is tried both ways with full
//      propagation; a side that contradicts fixes the cell to the other value,
//      and cells both trials agree on are fixed too. Repeated until a pass
//      moves nothing.
//   3. Backtracking search: branch on the first unknown cell of the line with
//      the fewest unknown cells, filled first; every branch re-runs propagation
//      to a fixed point, so the search tree stays small.
//
// Determinism: no clock, no randomness, no environment input. The search is
// bounded by fixed budgets counted in line solves (work, not time): one per
// puzzle, so a single hard puzzle cannot starve the rest of the set, and one
// for the whole run, so the total wall stays well inside the 60 s limit even
// on a slower grader. Two runs on the same input produce byte-identical output.
//
// Input:  /input/<id>/puzzle.txt  ("<width> <height>", then one clue line per
//         row top to bottom, then one per column left to right; "0" = no blocks)
//         (overridable with MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR)
// Output: /output/<id>/solution.txt — one line per row, '#' filled, '.' empty.
//
// Node 22 runs this file as-is (erasable TypeScript only: annotations and
// interfaces, no enums / namespaces / parameter properties).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

function readPuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const clue = (l: string): number[] => {
    const t = l.trim();
    return t === '' || t === '0' ? [] : t.split(/\s+/).map(Number);
  };
  return {
    width: width!,
    height: height!,
    rows: lines.slice(1, 1 + height!).map(clue),
    cols: lines.slice(1 + height!, 1 + height! + width!).map(clue),
  };
}

// ---------------------------------------------------------------------------
// Work budget (deterministic: counted in line solves, never the clock)
// ---------------------------------------------------------------------------

const WORK_BUDGET_PER_PUZZLE = 120000;
const WORK_BUDGET_TOTAL = 300000;
let puzzleWork = 0;
let totalWork = 0;
let budgetExhausted = false;

function spendWork(n: number): boolean {
  puzzleWork += n;
  totalWork += n;
  if (puzzleWork > WORK_BUDGET_PER_PUZZLE || totalWork > WORK_BUDGET_TOTAL) {
    budgetExhausted = true;
    return false;
  }
  return true;
}

function resetPuzzleBudget(): void {
  puzzleWork = 0;
  budgetExhausted = totalWork > WORK_BUDGET_TOTAL;
}

// ---------------------------------------------------------------------------
// Line solving
// ---------------------------------------------------------------------------

// Reusable scratch for one line. Sized for the longest line / longest clue.
interface LineWorkspace {
  f: Uint8Array; // (n+1) x (k+1): blocks 0..j-1 placeable in the first i cells
  g: Uint8Array; // (n+1) x (k+1): blocks j..k-1 placeable in cells [i..n)
  emptyPref: Int32Array; // prefix counts of known-empty cells
  fillPref: Int32Array; // prefix counts of known-filled cells
}

function makeLineWorkspace(maxN: number, maxK: number): LineWorkspace {
  const size = (maxN + 1) * (maxK + 1);
  return {
    f: new Uint8Array(size),
    g: new Uint8Array(size),
    emptyPref: new Int32Array(maxN + 1),
    fillPref: new Int32Array(maxN + 1),
  };
}

// Solve one line in place: `cells` (length n, values UNKNOWN/EMPTY/FILLED) is
// updated with every cell forced by its clue. Returns 0 = ok, 1 = contradiction.
function solveLine(cells: Int8Array, n: number, clue: number[], ws: LineWorkspace): number {
  const k = clue.length;
  const W = k + 1;
  const { f, g, emptyPref, fillPref } = ws;
  const at = (i: number, j: number): number => i * W + j;

  emptyPref[0] = 0;
  fillPref[0] = 0;
  for (let i = 0; i < n; i++) {
    emptyPref[i + 1] = emptyPref[i] + (cells[i] === EMPTY ? 1 : 0);
    fillPref[i + 1] = fillPref[i] + (cells[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => emptyPref[b] - emptyPref[a] === 0;
  const noFilled = (a: number, b: number): boolean => fillPref[b] - fillPref[a] === 0;

  // Forward: blocks 0..j-1 inside the first i cells.
  for (let j = 0; j <= k; j++) f[at(0, j)] = j === 0 ? 1 : 0;
  for (let i = 1; i <= n; i++) {
    f[at(i, 0)] = f[at(i - 1, 0)] === 1 && cells[i - 1] !== FILLED ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let ok = 0;
      if (f[at(i - 1, j)] === 1 && cells[i - 1] !== FILLED) {
        ok = 1; // leave cell i-1 empty
      } else {
        const len = clue[j - 1]!;
        if (i >= len && noEmpty(i - len, i)) {
          if (j === 1) {
            if (f[at(i - len, 0)] === 1) ok = 1;
          } else if (i - len >= 1 && cells[i - len - 1] !== FILLED && f[at(i - len - 1, j - 1)] === 1) {
            ok = 1; // block j-1 ends at i, preceded by a separator
          }
        }
      }
      f[at(i, j)] = ok;
    }
  }
  if (f[at(n, k)] !== 1) return 1;

  // Backward: blocks j..k-1 inside cells [i..n).
  for (let j = 0; j <= k; j++) g[at(n, j)] = j === k ? 1 : 0;
  for (let i = n - 1; i >= 0; i--) {
    g[at(i, k)] = g[at(i + 1, k)] === 1 && cells[i] !== FILLED ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      let ok = 0;
      if (g[at(i + 1, j)] === 1 && cells[i] !== FILLED) {
        ok = 1; // leave cell i empty
      } else {
        const len = clue[j]!;
        if (i + len <= n && noEmpty(i, i + len)) {
          if (j === k - 1) {
            if (g[at(i + len, k)] === 1) ok = 1;
          } else if (i + len < n && cells[i + len] !== FILLED && g[at(i + len + 1, j + 1)] === 1) {
            ok = 1; // block j starts at i, followed by a separator
          }
        }
      }
      g[at(i, j)] = ok;
    }
  }

  // Deduce: a cell filled in every placement is filled; empty in every one is empty.
  for (let c = 0; c < n; c++) {
    if (cells[c] !== UNKNOWN) continue;
    let canEmpty = 0;
    for (let j = 0; j <= k; j++) {
      if (f[at(c, j)] === 1 && g[at(c + 1, j)] === 1) {
        canEmpty = 1;
        break;
      }
    }
    let canFill = 0;
    for (let j = 0; j < k && canFill === 0; j++) {
      const len = clue[j]!;
      const sMin = Math.max(0, c - len + 1);
      const sMax = Math.min(c, n - len);
      for (let s = sMin; s <= sMax; s++) {
        if (!noEmpty(s, s + len)) continue;
        const beforeOk = j === 0
          ? f[at(s, 0)] === 1
          : s >= 1 && cells[s - 1] !== FILLED && f[at(s - 1, j)] === 1;
        if (!beforeOk) continue;
        const afterOk = j === k - 1
          ? g[at(s + len, k)] === 1
          : s + len < n && cells[s + len] !== FILLED && g[at(s + len + 1, j + 1)] === 1;
        if (afterOk) {
          canFill = 1;
          break;
        }
      }
    }
    if (canFill === 1 && canEmpty === 0) cells[c] = FILLED;
    else if (canFill === 0 && canEmpty === 1) cells[c] = EMPTY;
    else if (canFill === 0 && canEmpty === 0) return 1;
  }
  return 0;
}

// Check a fully known line against its clue by a direct scan.
function verifyLine(cells: Int8Array, n: number, clue: number[]): boolean {
  let bi = 0;
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (cells[i] === FILLED) {
      run++;
    } else {
      if (run > 0) {
        if (bi >= clue.length || clue[bi] !== run) return false;
        bi++;
        run = 0;
      }
    }
  }
  if (run > 0) {
    if (bi >= clue.length || clue[bi] !== run) return false;
    bi++;
  }
  return bi === clue.length;
}

// ---------------------------------------------------------------------------
// Whole-grid propagation (dirty-line driven)
// ---------------------------------------------------------------------------

// Propagate to a fixed point. dirtyRows/dirtyCols are flag arrays consumed in
// place (a line is re-solved when one of its cells changed). Returns 0 =
// solved, 1 = stuck (unknowns remain), 2 = contradiction. Every line is
// verified against its clue at the point its last cell is set, so a grid with
// no unknowns left is a verified solution.
function propagate(
  p: Puzzle,
  grid: Int8Array,
  dirtyRows: Uint8Array,
  dirtyCols: Uint8Array,
  line: Int8Array,
  ws: LineWorkspace,
): number {
  const W = p.width;
  const H = p.height;
  const queue: number[] = [];
  const inQueue = new Uint8Array(H + W);
  for (let y = 0; y < H; y++) {
    if (dirtyRows[y] === 1) {
      queue.push(y);
      inQueue[y] = 1;
    }
  }
  for (let x = 0; x < W; x++) {
    if (dirtyCols[x] === 1) {
      queue.push(H + x);
      inQueue[H + x] = 1;
    }
  }
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++]!;
    inQueue[id] = 0;
    if (!spendWork(1)) return 1; // budget spent: stop as "stuck", deterministically
    if (id < H) {
      const y = id;
      dirtyRows[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        line[x] = grid[y * W + x]!;
        if (line[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) {
        if (!verifyLine(line, W, p.rows[y]!)) return 2;
        continue;
      }
      if (solveLine(line, W, p.rows[y]!, ws) === 1) return 2;
      for (let x = 0; x < W; x++) {
        if (line[x] !== grid[y * W + x]) {
          grid[y * W + x] = line[x]!;
          const cid = H + x;
          if (inQueue[cid] === 0) {
            queue.push(cid);
            inQueue[cid] = 1;
          }
        }
      }
    } else {
      const x = id - H;
      dirtyCols[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        line[y] = grid[y * W + x]!;
        if (line[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) {
        if (!verifyLine(line, H, p.cols[x]!)) return 2;
        continue;
      }
      if (solveLine(line, H, p.cols[x]!, ws) === 1) return 2;
      for (let y = 0; y < H; y++) {
        if (line[y] !== grid[y * W + x]) {
          grid[y * W + x] = line[y]!;
          if (inQueue[y] === 0) {
            queue.push(y);
            inQueue[y] = 1;
          }
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 1;
  return 0;
}

function allDirty(p: Puzzle): [Uint8Array, Uint8Array] {
  return [new Uint8Array(p.height).fill(1), new Uint8Array(p.width).fill(1)];
}

function cellDirty(p: Puzzle, cell: number): [Uint8Array, Uint8Array] {
  const dr = new Uint8Array(p.height);
  const dc = new Uint8Array(p.width);
  dr[(cell / p.width) | 0] = 1;
  dc[cell % p.width] = 1;
  return [dr, dc];
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

// Probe every unknown cell both ways (row-major order): a side that
// contradicts fixes the cell to the other value, and cells both trials agree
// on are fixed too. Repeats until a full pass moves nothing: the later passes
// fix the most, so there is no pass cap, only the shared work budget.
function probeRoot(p: Puzzle, grid: Int8Array, line: Int8Array, ws: LineWorkspace): number {
  const W = p.width;
  for (;;) {
    if (budgetExhausted) return 1;
    const [dr0, dc0] = allDirty(p);
    const st0 = propagate(p, grid, dr0, dc0, line, ws);
    if (st0 !== 1) return st0;
    let moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (budgetExhausted) return 1;
      if (grid[cell] !== UNKNOWN) continue;
      // Trial FILLED.
      const trialF = grid.slice();
      trialF[cell] = FILLED;
      const [drF, dcF] = cellDirty(p, cell);
      const sF = propagate(p, trialF, drF, dcF, line, ws);
      if (budgetExhausted) return 1;
      if (sF === 2) {
        grid[cell] = EMPTY;
        const [dr, dc] = cellDirty(p, cell);
        const s = propagate(p, grid, dr, dc, line, ws);
        if (s !== 1) return s;
        moved = true;
        continue;
      }
      if (sF === 0) {
        grid.set(trialF);
        return 0;
      }
      // Trial EMPTY.
      const trialE = grid.slice();
      trialE[cell] = EMPTY;
      const [drE, dcE] = cellDirty(p, cell);
      const sE = propagate(p, trialE, drE, dcE, line, ws);
      if (budgetExhausted) return 1;
      if (sE === 2) {
        grid[cell] = FILLED;
        const [dr, dc] = cellDirty(p, cell);
        const s = propagate(p, grid, dr, dc, line, ws);
        if (s !== 1) return s;
        moved = true;
        continue;
      }
      if (sE === 0) {
        grid.set(trialE);
        return 0;
      }
      // Merge what both trials agree on.
      const changedCells: number[] = [];
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN && trialF[i] !== UNKNOWN && trialF[i] === trialE[i]) {
          grid[i] = trialF[i]!;
          changedCells.push(i);
        }
      }
      if (changedCells.length > 0) {
        moved = true;
        const dr = new Uint8Array(p.height);
        const dc = new Uint8Array(p.width);
        for (const i of changedCells) {
          dr[(i / W) | 0] = 1;
          dc[i % W] = 1;
        }
        const s = propagate(p, grid, dr, dc, line, ws);
        if (s !== 1) return s;
      }
    }
    if (!moved) return 1;
  }
  return 1;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// The unknown cell to branch on: the first unknown cell of the line with the
// fewest unknown cells. Returns -1 when the grid has no unknown cell.
function branchCell(p: Puzzle, grid: Int8Array): number {
  const W = p.width;
  const H = p.height;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

function dfs(p: Puzzle, grid: Int8Array, line: Int8Array, ws: LineWorkspace, depth: number): Int8Array | null {
  if (budgetExhausted || depth > 2000) return null;
  const cell = branchCell(p, grid);
  if (cell < 0) return grid; // no unknowns: already verified by propagation
  for (const v of [FILLED, EMPTY]) {
    if (budgetExhausted) return null;
    const child = grid.slice();
    child[cell] = v;
    const [dr, dc] = cellDirty(p, cell);
    const st = propagate(p, child, dr, dc, line, ws);
    if (st === 2) continue;
    if (st === 0) return child;
    if (budgetExhausted) return null;
    const solved = dfs(p, child, line, ws, depth + 1);
    if (solved !== null) return solved;
    if (budgetExhausted) return null;
  }
  return null;
}

function solvePuzzle(p: Puzzle): Int8Array {
  resetPuzzleBudget();
  const maxN = Math.max(p.width, p.height);
  let maxK = 0;
  for (const c of p.rows) maxK = Math.max(maxK, c.length);
  for (const c of p.cols) maxK = Math.max(maxK, c.length);
  const ws = makeLineWorkspace(maxN, maxK);
  const line = new Int8Array(maxN);
  const grid = new Int8Array(p.width * p.height).fill(UNKNOWN);

  const [dr, dc] = allDirty(p);
  const st = propagate(p, grid, dr, dc, line, ws);
  if (st === 0) return grid;
  if (st === 1 && !budgetExhausted) {
    const pr = probeRoot(p, grid, line, ws);
    if (pr === 0) return grid;
    if (pr === 1 && !budgetExhausted) {
      const solved = dfs(p, grid, line, ws, 0);
      if (solved !== null) return solved;
    }
  }
  return grid; // best effort: line-solved partial grid, unknowns written as empty
}

function gridText(p: Puzzle, grid: Int8Array): string {
  const rows: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let s = '';
    for (let x = 0; x < p.width; x++) s += grid[y * p.width + x] === FILLED ? '#' : '.';
    rows.push(s);
  }
  return rows.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Main: one run answers every instance of the set.
// ---------------------------------------------------------------------------

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const grid = solvePuzzle(puzzle);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
