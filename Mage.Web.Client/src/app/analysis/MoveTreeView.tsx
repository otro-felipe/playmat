import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { ReviewRating } from '../replay/ReplayDecision';
import { decisionPresentation } from '../replay/decisionPresentation';
import { usePlayerNames } from '../ui/usePlayerIdentity';
import { entryMoment, knownStatus } from './entryPresentation';
import type { MoveTree as Tree, TreeItem, TreeLine, TreeMove } from './moveTree';
import styles from './MoveTree.module.css';

export function MoveTree({ tree, selected, onSelect, seatLabel }: {
  tree: Tree;
  selected?: TreeMove;
  onSelect: (move: TreeMove) => void;
  seatLabel: (seatKey: string | undefined) => string;
}) {
  const t = useT();
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(new Set());
  const [closedVariations, setClosedVariations] = useState<ReadonlySet<string>>(new Set());
  const toggle = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  };
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    root.current?.querySelector<HTMLElement>('[aria-current="step"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [selected?.key]);

  function renderLine(line: TreeLine, depth: number): ReactNode {
    return <ol className={styles.line} data-depth={depth}>
      {line.items.map((item) => <li key={item.key}>{renderItem(item, depth)}</li>)}
    </ol>;
  }

  function renderItem(item: TreeItem, depth: number): ReactNode {
    if (item.kind === 'move') return <Move move={item} selected={selected?.key === item.key} onSelect={onSelect} seatLabel={seatLabel} />;
    if (item.kind === 'trivial') {
      const holdsSelection = item.moves.some((move) => move.key === selected?.key);
      const open = holdsSelection || openRuns.has(item.key);
      return <div className={styles.run}>
        <button type="button" className={styles.runToggle} aria-expanded={open} disabled={holdsSelection}
          onClick={() => setOpenRuns((set) => toggle(set, item.key))}>
          {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          {t('analysis.trivialRun', { count: item.moves.length })}
        </button>
        {open && <ol className={styles.line}>{item.moves.map((move) => <li key={move.key}>
          <Move move={move} selected={selected?.key === move.key} onSelect={onSelect} seatLabel={seatLabel} />
        </li>)}</ol>}
      </div>;
    }
    const holdsSelection = !!selected && containsMove(item.line, selected.key);
    const open = holdsSelection || !closedVariations.has(item.key);
    return <div className={styles.variation} data-depth={depth + 1}>
      <button type="button" className={styles.variationToggle} aria-expanded={open} disabled={holdsSelection}
        aria-label={t(open ? 'analysis.collapseVariation' : 'analysis.expandVariation', { title: item.fork.title })}
        onClick={() => setClosedVariations((set) => toggle(set, item.key))}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        <GitBranch size={14} aria-hidden="true" />
      </button>
      {open ? renderLine(item.line, depth + 1) : (
        <button type="button" className={styles.collapsed} onClick={() => onSelect(item.line.moves[0])}>
          {item.fork.title || t('analysis.untitledFork')}
        </button>
      )}
    </div>;
  }

  return <div ref={root} className={styles.tree} role="navigation" aria-label={t('analysis.moveTree')} aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown">
    {tree.main.moves.length === 0 && tree.main.items.length === 0
      ? <p className={styles.empty}>{t('analysis.noEntries')}</p>
      : renderLine(tree.main, 0)}
  </div>;
}

function containsMove(line: TreeLine, key: string): boolean {
  return line.moves.some((move) => move.key === key) || line.items.some((item) => item.kind === 'variation' && containsMove(item.line, key));
}

function Move({ move, selected, onSelect, seatLabel }: {
  move: TreeMove; selected: boolean; onSelect: (move: TreeMove) => void; seatLabel: (seatKey: string | undefined) => string;
}) {
  const t = useT();
  const formatName = usePlayerNames();
  let label: ReactNode;
  if (move.forkStart) {
    label = <><span className={styles.forkTitle}>{move.forkStart.title || t('analysis.untitledFork')}</span>
      <span className={styles.status}>{t(`analysis.forkStatus.${knownStatus(move.forkStart.status)}`)}</span></>;
  } else if (move.entry) {
    const moment = entryMoment(move.entry, seatLabel(move.seatKey));
    label = decisionPresentation(moment, t, formatName).fullTitle;
  } else {
    label = move.text;
  }
  return <button type="button" className={styles.move} data-trivial={move.trivial || undefined} data-fork-start={move.forkStart ? true : undefined}
    data-rating={move.category ?? undefined} aria-current={selected ? 'step' : undefined} data-move-key={move.key} onClick={() => onSelect(move)}>
    {move.turn !== undefined && !move.forkStart && <span className={styles.turn}>{t('analysis.turnShort', { turn: move.turn })}</span>}
    {move.category && !move.forkStart && <ReviewRating category={move.category} />}
    <span className={styles.text}>{label}</span>
  </button>;
}
