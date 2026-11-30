import { describe, expect, test } from 'vitest';
import { analysis, forkA, forkB, forkC, forkFrames } from './__fixtures__/analysis';
import { forkMovesOf, playerIdOfSeat, revealedProjection } from './analysisFrames';
import { buildMoveTree, forksOfGame, moveAt, moveKey, navigate, pathTo, type TreeItem, type TreeMove } from './moveTree';

const game = analysis.games[0];
const kinds = (items: readonly TreeItem[]) => items.map((item) => item.kind === 'move' ? `move:${item.cursor}`
  : item.kind === 'trivial' ? `trivial:${item.moves.map((move) => move.cursor).join(',')}` : `variation:${item.fork.id}`);

describe('move tree', () => {
  test('the main line holds every decision in cursor order, trivial runs collapsed and forks at their source cursor', () => {
    const tree = buildMoveTree('g1', [...game.entries].reverse(), analysis.forks);
    expect(tree.main.moves.map((move) => move.cursor)).toEqual([2, 4, 6, 8, 10, 14]);
    expect(kinds(tree.main.items)).toEqual(['move:2', 'trivial:4,6,8', 'move:10', 'variation:fork-a', 'variation:fork-c', 'move:14']);
    const ratings = tree.main.moves.map((move) => move.category);
    expect(ratings).toEqual(['best', 'equivalent', 'equivalent', 'equivalent', 'brilliant', 'blunder']);
  });

  test('a lone trivial decision stays inline, and a fork splits a trivial run where it branches', () => {
    const entries = game.entries.filter((entry) => entry.cursor !== 4);
    const fork = { ...forkC, id: 'mid', sourceCursor: 6 };
    const tree = buildMoveTree('g1', entries, [fork]);
    expect(kinds(tree.main.items)).toEqual(['move:2', 'move:6', 'variation:mid', 'move:8', 'move:10', 'move:14']);
  });

  test('forks of forks nest inside their parent fork, and only this game\'s forks are included', () => {
    const other = { ...forkA, id: 'other', sourceGameId: 'g2' };
    expect(forksOfGame('g1', [...analysis.forks, other]).map((fork) => fork.id)).toEqual(['fork-a', 'fork-b', 'fork-c']);
    const tree = buildMoveTree('g1', game.entries, [...analysis.forks, other]);
    const a = tree.forks.get('fork-a')!;
    // before its frames load a fork shows only its start, with its own forks right after it
    expect(kinds(a.items)).toEqual(['move:-1', 'variation:fork-b']);
    expect(a.parent?.anchor?.cursor).toBe(10);
    expect(tree.forks.get('fork-b')?.parent?.line).toBe(a);
    expect(tree.forks.has('other')).toBe(false);
  });

  test('loaded fork frames become the fork\'s moves, and nested forks hang at their cursor', () => {
    const moves = forkMovesOf(forkFrames);
    expect(moves).toEqual([
      { cursor: 1, frameCursor: 0, text: 'Alice passes', turn: 3 },
      { cursor: 3, frameCursor: 2, text: 'Bob casts Memory Deluge', turn: 3 },
    ]);
    const tree = buildMoveTree('g1', game.entries, [forkA, forkB], new Map([['fork-a', moves]]));
    expect(kinds(tree.forks.get('fork-a')!.items)).toEqual(['move:-1', 'move:1', 'variation:fork-b', 'move:3']);
  });

  test('arrow keys walk the current line and step between variations', () => {
    const tree = buildMoveTree('g1', game.entries, analysis.forks, new Map([['fork-a', forkMovesOf(forkFrames)]]));
    const at = (key: string) => tree.byKey.get(key)!;
    const ten = at(moveKey({ kind: 'game', id: 'g1' }, 10, 'alice'));
    const key = (move: TreeMove | undefined) => move?.key;
    expect(navigate(tree, undefined, 'next')).toBe(tree.main.moves[0]);
    expect(key(navigate(tree, ten, 'next'))).toBe(moveKey({ kind: 'game', id: 'g1' }, 14, 'bob'));
    expect(key(navigate(tree, ten, 'previous'))).toBe(moveKey({ kind: 'game', id: 'g1' }, 8, 'alice'));
    // ↓ enters the first variation after the move, ↓ again moves to its sibling, ↑ goes back
    const startA = navigate(tree, ten, 'down')!;
    expect(startA.forkStart?.id).toBe('fork-a');
    const startC = navigate(tree, startA, 'down')!;
    expect(startC.forkStart?.id).toBe('fork-c');
    expect(navigate(tree, startC, 'up')).toBe(startA);
    expect(navigate(tree, startA, 'up')).toBe(ten);
    // ← from a variation's first move goes back to the branch point; → walks the fork's own moves
    expect(navigate(tree, startA, 'previous')).toBe(ten);
    const passes = navigate(tree, startA, 'next')!;
    expect(passes.text).toBe('Alice passes');
    const startB = navigate(tree, passes, 'down')!;
    expect(startB.forkStart?.id).toBe('fork-b');
    expect(pathTo(tree, startB).map((line) => line.line.id)).toEqual(['g1', 'fork-a', 'fork-b']);
    expect(navigate(tree, tree.main.moves.at(-1), 'next')).toBeUndefined();
  });

  test('a URL cursor selects the exact move or the last one before it', () => {
    const tree = buildMoveTree('g1', game.entries, analysis.forks);
    expect(moveAt(tree, tree.main, 11)?.cursor).toBe(10);
    expect(moveAt(tree, tree.main, undefined)).toBeUndefined();
    expect(moveAt(tree, tree.forks.get('fork-a'), undefined)?.forkStart?.id).toBe('fork-a');
  });
});

describe('analysis frames', () => {
  const frame = { turn: 2, players: [{ playerId: 'p-alice', name: 'Alice' }, { playerId: 'p-bob', name: 'Bob' }], myHand: { x: { id: 'x' } } } as never;
  const hands = { 'p-alice': { a: { id: 'a', name: 'Fatal Push' } }, 'p-bob': { b: { id: 'b', name: 'Island' } } } as never;

  test('the public board hides every hand; revealing shows all of them with the seats\' knowledge', () => {
    const hidden = revealedProjection(frame, 'p-alice', { hands }, false);
    expect(hidden.view.myHand).toBeUndefined();
    expect(hidden.hands).toBeUndefined();
    const shown = revealedProjection(frame, 'p-alice', { hands, knowledge: { 'p-bob': {} } }, true);
    expect(Object.keys(shown.view.myHand ?? {})).toEqual(['a']);
    expect(Object.keys(shown.hands ?? {})).toEqual(['p-alice', 'p-bob']);
    expect(shown.knowledge).toEqual({ 'p-bob': {} });
  });

  test('seat keys match the frame\'s players by normalized name', () => {
    expect(playerIdOfSeat(frame, 'bob')).toBe('p-bob');
    expect(playerIdOfSeat(frame, 'mcp_x', 'Alice')).toBe('p-alice');
    expect(playerIdOfSeat(frame, 'carol')).toBeNull();
  });
});
