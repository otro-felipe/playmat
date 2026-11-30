import type { ReviewCategory } from '../replay/reviewData';
import type { AnalysisEntry, AnalysisFork, AnalysisLine } from './analysisApi';

/**
 * A lichess-style move tree for one game of an analysis: the game's decisions as the main line, and each fork as a
 * variation nested at its source cursor (forks of forks nested inside their parent fork's line).
 */

export interface TreeMove {
  kind: 'move';
  key: string;
  line: AnalysisLine;
  cursor: number;
  /** the frame cursor the board shows for this move */
  frameCursor: number;
  seatKey?: string;
  turn?: number;
  entry?: AnalysisEntry;
  /** a fork's own play (from its log), when it has no rated entry */
  text?: string;
  /** the first node of a fork's line: the position the fork starts from */
  forkStart?: AnalysisFork;
  category?: ReviewCategory;
  trivial: boolean;
}

export interface TrivialRun { kind: 'trivial'; key: string; moves: TreeMove[] }
export interface Variation { kind: 'variation'; key: string; fork: AnalysisFork; line: TreeLine }
export type TreeItem = TreeMove | TrivialRun | Variation;

export interface TreeLine {
  line: AnalysisLine;
  items: TreeItem[];
  /** every move of this line in order (trivial ones included), for navigation */
  moves: TreeMove[];
  /** the move of the parent line this line branches from (undefined: the main line, or a fork from the very start) */
  parent?: { line: TreeLine; anchor?: TreeMove };
  fork?: AnalysisFork;
}

export interface MoveTree {
  main: TreeLine;
  /** every move by key */
  byKey: Map<string, TreeMove>;
  /** the line each move belongs to */
  lineOf: Map<string, TreeLine>;
  /** each fork's line by fork id */
  forks: Map<string, TreeLine>;
}

/** A fork's moves once its frames are loaded: its log lines, at the cursor each was written. */
export interface ForkMove { cursor: number; frameCursor: number; text: string; turn?: number }

export const lineKey = (line: AnalysisLine) => `${line.kind}:${line.id}`;
export const moveKey = (line: AnalysisLine, cursor: number, seatKey = '') => `${lineKey(line)}@${cursor}${seatKey ? '/' + seatKey : ''}`;

export function isTrivial(entry: AnalysisEntry): boolean {
  return entry.trivial === true || entry.assessment === 'trivial';
}

function entryMove(gameId: string, entry: AnalysisEntry): TreeMove {
  const line: AnalysisLine = { kind: 'game', id: gameId };
  return {
    kind: 'move', key: moveKey(line, entry.cursor, entry.seatKey), line, cursor: entry.cursor,
    frameCursor: entry.frameCursor ?? entry.cursor, seatKey: entry.seatKey, turn: entry.turn ?? undefined, entry,
    category: entry.category ?? undefined, trivial: isTrivial(entry),
  };
}

/** Forks whose line belongs to this game: forks of the game and, recursively, forks of those forks. */
export function forksOfGame(gameId: string, forks: readonly AnalysisFork[]): AnalysisFork[] {
  const byParent = new Map<string, AnalysisFork[]>();
  for (const fork of forks) {
    const parent = fork.sourceForkId ?? fork.parentForkId;
    if (!parent) continue;
    byParent.set(parent, [...byParent.get(parent) ?? [], fork]);
  }
  const result: AnalysisFork[] = [];
  const visit = (fork: AnalysisFork) => {
    if (result.includes(fork)) return;
    result.push(fork);
    (byParent.get(fork.id) ?? []).forEach(visit);
  };
  forks.filter((fork) => !(fork.sourceForkId ?? fork.parentForkId) && fork.sourceGameId === gameId).forEach(visit);
  return result;
}

const byCursor = (a: { cursor: number; seatKey?: string }, b: { cursor: number; seatKey?: string }) =>
  a.cursor - b.cursor || (a.seatKey ?? '').localeCompare(b.seatKey ?? '');

const byStart = (a: AnalysisFork, b: AnalysisFork) => a.sourceCursor - b.sourceCursor
  || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.id.localeCompare(b.id);

/**
 * Builds the tree. `forkMoves` holds the moves of the forks whose frames are loaded; the others show only their start
 * node, with their own forks nested right after it.
 */
export function buildMoveTree(gameId: string, entries: readonly AnalysisEntry[], forks: readonly AnalysisFork[],
  forkMoves: ReadonlyMap<string, readonly ForkMove[]> = new Map()): MoveTree {
  const byKey = new Map<string, TreeMove>();
  const lineOf = new Map<string, TreeLine>();
  const forkLines = new Map<string, TreeLine>();
  const gameForks = forksOfGame(gameId, forks);
  const children = new Map<string, AnalysisFork[]>();
  for (const fork of gameForks) {
    const parent = fork.sourceForkId ?? fork.parentForkId;
    const key = parent ? lineKey({ kind: 'fork', id: parent }) : lineKey({ kind: 'game', id: gameId });
    children.set(key, [...children.get(key) ?? [], fork]);
  }

  function makeLine(line: AnalysisLine, moves: TreeMove[], fork?: AnalysisFork): TreeLine {
    const tree: TreeLine = { line, items: [], moves, fork };
    for (const move of moves) {
      byKey.set(move.key, move);
      lineOf.set(move.key, tree);
    }
    if (fork) forkLines.set(fork.id, tree);
    // variations hang after the last move at or before their source cursor
    const variations = (children.get(lineKey(line)) ?? []).slice().sort(byStart);
    const after = new Map<number, AnalysisFork[]>();
    const leading: AnalysisFork[] = [];
    for (const child of variations) {
      let anchor = -1;
      moves.forEach((move, index) => {
        if (move.cursor <= child.sourceCursor) anchor = index;
      });
      // a fork's own start node is always its first move: a fork from that position nests after it
      if (anchor === -1 && fork) anchor = 0;
      if (anchor === -1) leading.push(child);
      else after.set(anchor, [...after.get(anchor) ?? [], child]);
    }
    const variation = (child: AnalysisFork, anchor?: TreeMove): Variation => {
      const childLine = forkLine(child);
      childLine.parent = { line: tree, anchor };
      return { kind: 'variation', key: `variation:${child.id}`, fork: child, line: childLine };
    };
    let run: TreeMove[] = [];
    const flush = () => {
      if (run.length >= 2) tree.items.push({ kind: 'trivial', key: `trivial:${run[0].key}`, moves: run });
      else tree.items.push(...run);
      run = [];
    };
    tree.items.push(...leading.map((child) => variation(child)));
    moves.forEach((move, index) => {
      if (move.trivial && !move.forkStart) run.push(move);
      else {
        flush();
        tree.items.push(move);
      }
      const hanging = after.get(index);
      if (hanging) {
        flush();
        tree.items.push(...hanging.map((child) => variation(child, move)));
      }
    });
    flush();
    return tree;
  }

  function forkLine(fork: AnalysisFork): TreeLine {
    const line: AnalysisLine = { kind: 'fork', id: fork.id };
    const start: TreeMove = { kind: 'move', key: moveKey(line, -1), line, cursor: -1, frameCursor: 0, forkStart: fork, trivial: false };
    const own = (forkMoves.get(fork.id) ?? []).slice().sort(byCursor).map((move): TreeMove => ({
      kind: 'move', key: moveKey(line, move.cursor), line, cursor: move.cursor, frameCursor: move.frameCursor,
      text: move.text, turn: move.turn, trivial: false,
    }));
    return makeLine(line, [start, ...own], fork);
  }

  const mainLine: AnalysisLine = { kind: 'game', id: gameId };
  const main = makeLine(mainLine, entries.map((entry) => entryMove(gameId, entry)).sort(byCursor));
  return { main, byKey, lineOf, forks: forkLines };
}

/** The variations that branch right after a move (in the order the tree shows them). */
function variationsAt(tree: MoveTree, move: TreeMove): TreeLine[] {
  const line = tree.lineOf.get(move.key);
  return (line?.items ?? []).flatMap((item) => item.kind === 'variation' && item.line.parent?.anchor === move ? [item.line] : []);
}

function siblings(line: TreeLine): TreeLine[] {
  const parent = line.parent;
  if (!parent) return [line];
  return parent.line.items.flatMap((item) => item.kind === 'variation' && item.line.parent?.anchor === parent.anchor ? [item.line] : []);
}

export type TreeDirection = 'previous' | 'next' | 'up' | 'down';

/**
 * Keyboard navigation: ←/→ along the current line (back to the branch point before a variation's first move), ↓ into
 * the first variation after this move or to the next sibling variation, ↑ to the previous sibling or back to the
 * branch point.
 */
export function navigate(tree: MoveTree, current: TreeMove | undefined, direction: TreeDirection): TreeMove | undefined {
  if (!current) return direction === 'next' || direction === 'down' ? tree.main.moves[0] : undefined;
  const line = tree.lineOf.get(current.key);
  if (!line) return undefined;
  const index = line.moves.indexOf(current);
  switch (direction) {
    case 'next':
      return line.moves[index + 1];
    case 'previous':
      return index > 0 ? line.moves[index - 1] : line.parent?.anchor;
    case 'down': {
      const own = variationsAt(tree, current)[0];
      if (own) return own.moves[0];
      const peers = siblings(line);
      const next = peers[peers.indexOf(line) + 1];
      return line.parent && next ? next.moves[0] : undefined;
    }
    case 'up': {
      if (!line.parent) return undefined;
      const peers = siblings(line);
      const previous = peers[peers.indexOf(line) - 1];
      return previous ? previous.moves[0] : line.parent.anchor ?? line.parent.line.moves[0];
    }
  }
}

/** Lines from the main line down to the one holding this move (to open collapsed variations on the way). */
export function pathTo(tree: MoveTree, move: TreeMove | undefined): TreeLine[] {
  const path: TreeLine[] = [];
  let line = move ? tree.lineOf.get(move.key) : undefined;
  while (line) {
    path.unshift(line);
    line = line.parent?.line;
  }
  return path;
}

/** Find the move to select for a URL (?cursor, ?fork): the exact cursor, else the last move before it. */
export function moveAt(tree: MoveTree, line: TreeLine | undefined, cursor: number | undefined): TreeMove | undefined {
  if (!line) return undefined;
  if (cursor === undefined) return line.fork ? line.moves[0] : undefined;
  return line.moves.filter((move) => move.cursor <= cursor).at(-1) ?? line.moves[0];
}
