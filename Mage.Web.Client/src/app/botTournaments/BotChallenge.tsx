import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, FastForward, Play, Undo2 } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useStore } from 'zustand';
import { DeckSerializer } from '../../core/decks/DeckSerializer';
import type { DeckCardInfo } from '../../core/decks/types';
import type { GameView } from '../../protocol/generated/views';
import { registerMessages, useT, type MessageKey, type Translate } from '../i18n';
import messages from '../i18n/en/botTournaments';
import tournamentMessages from '../i18n/en/events';
import { request, TournamentRequestError } from '../tournaments/tournamentApi';
import { MatchErrorBoundary } from '../match/MatchErrorBoundary';
import { MatchStage } from '../match/MatchStage';
import { Button } from '../ui/Button';
import { CardPreviewName } from '../ui/CardMarkdown';
import { Dialog } from '../ui/Dialog';
import { RuleText } from './BotRuleCard';
import { botTournamentPath, ownedBotsApi } from './botTournamentApi';
import { replayDecisionText } from './botDecisionText';
import { ChallengeBoard, ChallengeReplay } from './ChallengeReplay';
import { ChallengeTable, describeCall, type BoardCall, type BoardPrompt } from './challengeTable';
import { downloadReplay, type ChallengeFrame, type ChallengeResult, type ChallengeStep } from './challengeReplayFile';
import { word } from './ruleWords';
import styles from './BotChallenge.module.css';

registerMessages(tournamentMessages);
registerMessages(messages);

type Bot = { botId: string; name: string; archetype: string; versionId: string; format: 'Pioneer' };
type SavedDeck = { id: string; name: string; format: string };
type Option = {
  id: string; type: string; card?: string; player?: string; zone?: string; index?: number; controller?: string;
  value?: string | number | boolean;
  mode?: { text?: string; additional_mana_cost?: string };
};
type Decision = {
  type: 'decision'; id: number; decision: string; prompt?: string; view: GameView; options: Option[];
  /** the decision as the board's prompt: answered by clicking the board */
  board?: BoardPrompt;
  context: { source_card?: string | null; your_turn?: boolean; remaining_mana_cost?: string; enter_untapped_life?: number };
  steps?: ChallengeStep[];
};
type Finished = { type: 'finished'; status: 'complete' | 'incomplete'; winner: number | null; turns: number; steps?: ChallengeStep[] };
/** `undo`: the visitor's last decision this turn, which the game can return to */
type Session = { sessionId: string; state: Decision | Finished; undo?: number };
/** the visitor's answer: one of the decision's options (the panel), or what the board sent */
type Answer = { id: number; asked: Decision; choice: string } & ({ option: string; call?: never } | { call: BoardCall; option?: never });
type Archive = { frames: ChallengeFrame[]; result: ChallengeResult };
type DeckLine = { name: string; count: number };
type Start = { versionId: string; first?: 0 | 1 } & ({ deckId: string } | { deck: { main: DeckLine[]; sideboard: DeckLine[]; companion?: string } });

const decisionLabels: Record<string, MessageKey> = {
  mulligan: 'botChallenge.mulliganPrompt', priority: 'botChallenge.priorityPrompt',
  target: 'botChallenge.targetPrompt', mana: 'botChallenge.manaPrompt', attackers: 'botChallenge.attackPrompt',
  blockers: 'botChallenge.blockPrompt', cards: 'botChallenge.cardsPrompt', mode: 'botChallenge.modePrompt',
  bottom: 'botChallenge.bottomPrompt', trigger_order: 'botChallenge.triggerPrompt', amount: 'botChallenge.numberPrompt',
};
/** Decisions whose result the visitor sees on the board anyway; the others say only what the bot is deciding. */
const publicDecisions = new Set(['priority', 'attackers', 'blockers', 'target', 'block_target', 'mulligan', 'ability', 'mode']);
const paces = [0.5, 1, 2, 4];
const paceKey = 'playmat.botChallenge.pace';
/** How long a step stays on screen at 1×: a decision long enough to read, a board change long enough to follow. */
const stepDelay = (step: ChallengeStep) => step.decision ? 1200 : 650;

function savedPace() {
  try {
    const value = Number(localStorage.getItem(paceKey));
    return paces.includes(value) ? value : 1;
  } catch { return 1; }
}

/** What the bot did, as the visitor may know it during play: its rule and reasoning wait for the replay. */
function stepCaption(t: Translate, step: ChallengeStep) {
  const { decision } = step;
  if (!decision) return '';
  const kind = decision.kind ?? '';
  if (!publicDecisions.has(kind)) return word(t, 'decision', kind);
  const choices = Array.isArray(decision.chosen) ? decision.chosen : decision.chosen ? [decision.chosen] : [];
  return replayDecisionText(t, decision, choices) || word(t, 'decision', kind);
}

const simpleOptions: Record<string, MessageKey> = {
  pass:'botChallenge.pass', keep:'botChallenge.keep', mulligan:'botChallenge.mulligan', done:'botChallenge.done',
  decline:'botChallenge.decline', yes:'botChallenge.yes', attack_all:'botChallenge.attackAll', stop:'botChallenge.done',
};

function deckEntries(cards: DeckCardInfo[] = []): DeckLine[] {
  const totals = new Map<string, number>();
  for (const card of cards) {
    const name = card.cardName?.trim();
    const count = card.amount;
    if (!name || typeof count !== 'number' || !Number.isInteger(count) || count <= 0) continue;
    totals.set(name, (totals.get(name) ?? 0) + count);
  }
  return [...totals].map(([name, count]) => ({ name, count }));
}

function restoreSession(key: string) {
  try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; }
}

function rememberSession(key: string, id: string) {
  try {
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch { /* Storage can be unavailable in a private browser. The game can continue in the current page. */ }
}

export function BotChallengeScreen() {
  const { botId = '' } = useParams();
  const [params] = useSearchParams();
  const versionId = params.get('versionId') ?? '';
  return <BotChallenge key={`${botId}/${versionId}`} botId={botId} versionId={versionId} />;
}

function BotChallenge({ botId, versionId }: { botId: string; versionId: string }) {
  const t = useT();
  const client = useQueryClient();
  const base = `${ownedBotsApi}/${encodeURIComponent(botId)}/challenge`;
  const storageKey = `playmat.botChallenge/${botId}/${versionId}`;
  const [sessionId, setSessionId] = useState(() => restoreSession(storageKey));
  const [ending, setEnding] = useState(false);
  const endButton = useRef<HTMLButtonElement>(null);
  // The game as it is played, kept in this tab only: the local replay and its download.
  const log = useRef<ChallengeFrame[]>([]);
  /** where each of the visitor's answers starts in the log, so an undo can cut the log back to it */
  const marks = useRef(new Map<number, number>());
  const [queue, setQueue] = useState<{ steps: ChallengeStep[]; index: number } | null>(null);
  const [archive, setArchive] = useState<Archive | null>(null);
  const [watching, setWatching] = useState(false);
  const [pace, setPace] = useState(savedPace);
  const bot = useQuery({
    queryKey: ['bot-challenge-version', botId, versionId],
    queryFn: ({ signal }) => request<Bot>(base + (versionId ? '?versionId=' + encodeURIComponent(versionId) : ''), undefined, signal),
    retry: false,
  });
  const sessionPath = `${base}/${encodeURIComponent(sessionId)}`;
  const session = useQuery({
    queryKey: ['bot-challenge-session', botId, sessionId],
    queryFn: ({ signal }) => request<Session>(sessionPath, undefined, signal),
    enabled: !!sessionId,
    staleTime: Infinity,
    gcTime: 30_000,
    retry: false,
  });

  function receive(response: Session, answer?: Answer) {
    if (answer) {
      if (!marks.current.has(answer.id)) marks.current.set(answer.id, log.current.length);
      log.current.push({ view: answer.asked.view, human: { kind: answer.asked.decision, choice: answer.choice } });
    }
    const steps = response.state.steps ?? [];
    log.current.push(...steps);
    setQueue(steps.length ? { steps, index: 0 } : null);
    if (response.state.type === 'finished') {
      const { status, winner, turns } = response.state;
      setArchive({ frames: log.current, result: { status, winner, turns } });
    }
    client.setQueryData(['bot-challenge-session', botId, response.sessionId], response);
    rememberSession(storageKey, response.sessionId);
    setSessionId(response.sessionId);
  }

  function forget() {
    log.current = [];
    marks.current = new Map();
    setQueue(null);
    setArchive(null);
    setWatching(false);
  }

  function resetSession(keep: boolean) {
    if (keep && log.current.length && !archive) setArchive({ frames: log.current, result: { status: 'ended', winner: null } });
    if (!keep) forget();
    // a game ended during the bot's turn stops playing it back: its steps are already in the replay
    setQueue(null);
    rememberSession(storageKey, '');
    setSessionId('');
    setEnding(false);
  }

  const start = useMutation({
    mutationFn: (body: Start) => request<Session>(base, body),
    onMutate: forget,
    onSuccess: (response) => receive(response),
  });
  const action = useMutation({
    mutationFn: ({ id, option, call }: Answer) => request<Session>(sessionPath + '/action', option !== undefined ? { id, option } : { id, call }),
    onSuccess: receive,
    async onError(error) {
      if (error instanceof TournamentRequestError && error.status === 409) await session.refetch();
    },
  });
  const undo = useMutation({
    mutationFn: (id: number) => request<Session>(sessionPath + '/undo', { id }),
    onSuccess(response, id) {
      const at = marks.current.get(id);
      if (at !== undefined) {
        log.current = log.current.slice(0, at);
        for (const [mark, position] of marks.current) if (position >= at) marks.current.delete(mark);
      }
      receive(response);
    },
  });
  const close = useMutation<{ closed: boolean }, Error, boolean>({
    // the variable says whether the game's replay stays to watch: yes when the visitor ends a game, no for a new one
    mutationFn: () => request<{ closed: boolean }>(sessionPath + '/close', {}),
    onSuccess: (_, keep) => resetSession(keep),
    onError(error, keep) {
      if (error instanceof TournamentRequestError && [404, 410].includes(error.status)) resetSession(keep);
    },
  });

  const step = queue?.steps[queue.index];
  useEffect(() => {
    if (!step) return;
    const timer = window.setTimeout(() => setQueue((current) => current && current.index + 1 < current.steps.length
      ? { ...current, index: current.index + 1 } : null), stepDelay(step) / pace);
    return () => window.clearTimeout(timer);
  }, [step, pace]);
  function choosePace(value: number) {
    setPace(value);
    try { localStorage.setItem(paceKey, String(value)); } catch { /* the pace still applies to this page */ }
  }

  const state = session.data?.state;
  const name = bot.data?.name;
  const lastView = archive?.frames.at(-1)?.view;
  const finished = !step && archive && (!state || state.type === 'finished');

  // The board: a live match stage fed by the challenge, for a game whose decisions come as the board's prompts.
  const [table, setTable] = useState<ChallengeTable | null>(null);
  const boardGame = state?.type === 'decision' && !!state.board;
  const answer = useEffectEvent((call: BoardCall) => {
    const asked = client.getQueryData<Session>(['bot-challenge-session', botId, sessionId])?.state;
    if (asked?.type !== 'decision') return Promise.reject(new Error(t('botChallenge.yourAction')));
    const choice = asked.decision === 'mulligan' && call.type === 'boolean'
      ? t(call.value ? 'botChallenge.mulligan' : 'botChallenge.keep')
      : describeCall(call, asked.view, { you: t('botChallenge.you'), opponent: name ?? t('botChallenge.opponent'),
        yes: t('botChallenge.yes'), no: t('botChallenge.no'), done: t('botChallenge.done') });
    return action.mutateAsync({ id: asked.id, call, asked, choice });
  });
  // a game is played on the board from its first board prompt to its result, the bot's last moves included
  const boardId = sessionId && (boardGame || table?.gameId === sessionId) ? sessionId : '';
  useEffect(() => {
    if (!boardId) return;
    const created = new ChallengeTable(boardId, {
      answer: (call) => answer(call),
      concede: () => setEnding(true),
    });
    // the table is an external system (an event bus and a game session) the board renders from
    // eslint-disable-next-line react-hooks/set-state-in-effect -- created and disposed with the challenge it plays
    setTable(created);
    return () => {
      created.dispose();
      setTable((current) => current === created ? null : current);
    };
  }, [boardId]);
  // the bot's turn, one board at a time; then the visitor's question
  useEffect(() => {
    if (table && step) table.show(step.view);
  }, [table, step]);
  useEffect(() => {
    if (table && !step && state?.type === 'decision' && state.board) table.ask(state.board, state.view);
  }, [table, step, state]);
  const onBoard = !!table && table.gameId === sessionId && (!!step || state?.type === 'decision');

  if (watching && archive) return <ChallengeReplay frames={archive.frames} bot={bot.data} result={archive.result}
    gameId={sessionId || 'challenge-replay'} close={() => setWatching(false)} />;
  const busy = action.isPending || undo.isPending || session.isFetching || close.isPending;
  const endDialog = <Dialog open={ending} onOpenChange={setEnding} title={t('botChallenge.endConfirm')} returnFocusRef={endButton}
    footer={<><Button variant="quiet" onClick={() => setEnding(false)}>{t('cup.cancel')}</Button>
      <Button variant="decision" busy={close.isPending} onClick={() => close.mutate(true)}>{t('botChallenge.end')}</Button></>}>
    {close.error && <p role="alert">{close.error.message}</p>}
  </Dialog>;
  if (onBoard && table) return <main className={styles.stage}>
    <header className={styles.strip}>
      <Link className={styles.back} to={botTournamentPath} aria-label={t('botCup.return')}><ArrowLeft size={18} aria-hidden="true" /></Link>
      <h1>{name ? t('botChallenge.title', { name }) : t('botChallenge.titlePending')}</h1>
      {step ? <BotTurn step={step} botName={name} pace={pace} choosePace={choosePace} skip={() => setQueue(null)} compact />
        : <p className={styles.turn} aria-live="polite"><strong>{t('botChallenge.yourMove')}</strong> {t('botChallenge.boardHint')}</p>}
      {!step && session.data?.undo !== undefined && <Button size="sm" variant="quiet" disabled={busy} busy={undo.isPending}
        title={t('botChallenge.undoHint')} onClick={() => undo.mutate(session.data!.undo!)}>
        <Undo2 size={16} aria-hidden="true" />{t('botChallenge.undo')}</Button>}
      <Button ref={endButton} size="sm" onClick={() => setEnding(true)}>{t('botChallenge.end')}</Button>
      {(action.error ?? undo.error) && <p role="alert" className={styles.stripError}>{(action.error ?? undo.error)?.message}</p>}
    </header>
    <div className={styles.table}>
      <MatchErrorBoundary gameId={table.gameId} backLabel={t('botChallenge.end')} onBack={() => setEnding(true)}>
        <ChallengeStage table={table} botName={name} onLeave={() => setEnding(true)} />
      </MatchErrorBoundary>
    </div>
    {endDialog}
  </main>;
  return <main className={state?.type === 'decision' || step || (finished && lastView) ? styles.playing : styles.page}>
    <header className={styles.header}>
      <Link className={styles.back} to={botTournamentPath}><ArrowLeft size={18} aria-hidden="true" />{t('botCup.return')}</Link>
      <div><h1>{name ? t('botChallenge.title', { name }) : t('botChallenge.titlePending')}</h1>
        {bot.data && <p>{bot.data.format} · {bot.data.archetype}</p>}</div>
      {state?.type === 'decision' && <Button ref={endButton} onClick={() => setEnding(true)}>{t('botChallenge.end')}</Button>}
    </header>
    {step ? <div className={styles.game}>
      <div className={styles.board}><ChallengeBoard view={step.view} gameId={sessionId} botName={name} /></div>
      <BotTurn step={step} botName={name} pace={pace} choosePace={choosePace} skip={() => setQueue(null)} />
    </div>
      : state?.type === 'decision' ? <div className={styles.game}>
        <div className={styles.board}><ChallengeBoard view={state.view} gameId={sessionId} botName={name} /></div>
        <DecisionPanel state={state} botName={name} disabled={busy}
          error={action.error?.message ?? undo.error?.message}
          undo={session.data?.undo !== undefined ? () => undo.mutate(session.data!.undo!) : undefined} undoing={undo.isPending}
          choose={(option, choice) => action.mutate({ id: state.id, option, asked: state, choice })} />
      </div>
      : finished && lastView ? <div className={styles.game}>
        <div className={styles.board}><ChallengeBoard view={lastView} gameId={sessionId || 'challenge-result'} botName={name} /></div>
        <ResultPanel result={archive.result} frames={archive.frames.length} busy={close.isPending} error={close.error?.message}
          watch={() => setWatching(true)} download={() => downloadReplay(bot.data, archive.result, archive.frames)}
          again={() => sessionId ? close.mutate(false) : resetSession(false)} />
      </div>
      : state?.type === 'finished' ? <section className={styles.panel} aria-label={t('botChallenge.result')}>
        <h2>{t(state.status === 'incomplete' ? 'botChallenge.incomplete'
          : state.winner === 0 ? 'botChallenge.won' : state.winner === 1 ? 'botChallenge.lost' : 'botChallenge.draw')}</h2>
        <p>{t('botChallenge.turns', { count: state.turns })}</p>
        <div><Button onClick={() => close.mutate(false)} busy={close.isPending}>{t('botChallenge.newGame')}</Button></div>
        {close.error && <p role="alert">{close.error.message}</p>}
      </section>
      : sessionId ? <section className={styles.panel}>
        {session.error ? <><p role="alert">{session.error.message}</p><div className={styles.actions}>
          <Button onClick={() => void session.refetch()}>{t('cup.retry')}</Button>
          <Button variant="quiet" onClick={() => resetSession(false)}>{t('botChallenge.chooseDeck')}</Button>
        </div></> : <p role="status">{t('cup.loading')}</p>}
      </section>
      : bot.data ? <ChallengeSetup bot={bot.data} busy={start.isPending} error={start.error?.message} begin={start.mutate} />
      : <section className={styles.panel}>
        {bot.error ? <><p role="alert">{bot.error.message}</p><div><Button onClick={() => void bot.refetch()}>{t('cup.retry')}</Button></div></> : <p role="status">{t('cup.loading')}</p>}
      </section>}
    {endDialog}
  </main>;
}

/** The live board of a challenge: the visitor's seat below, the bot's above, played with the mouse. */
function ChallengeStage({ table, botName, onLeave }: { table: ChallengeTable; botName?: string; onLeave(): void }) {
  const t = useT();
  const state = useStore(table.session.store);
  if (!state.view) return <p className={styles.waiting} role="status">{t('cup.loading')}</p>;
  return <MatchStage session={table.session} state={state} onLeave={onLeave} leaveLabel={t('botChallenge.end')}
    seatDisplayNames={{ You: t('botChallenge.you'), 'Ruleset Bot': botName ?? t('botChallenge.opponent') }} />;
}

/** The bot's turn played back at a readable pace: what it did, a speed, and a way to skip to the visitor's next prompt. */
function BotTurn({ step, botName, pace, choosePace, skip, compact }: {
  step: ChallengeStep; botName?: string; pace: number; choosePace(value: number): void; skip(): void; compact?: boolean;
}) {
  const t = useT();
  const caption = stepCaption(t, step);
  if (compact) return <aside className={styles.botStrip} aria-label={t('botChallenge.botActing', { name: botName ?? t('botChallenge.opponent') })}>
    <p className={styles.acting} aria-live="polite"><Play size={14} aria-hidden="true" />{t('botChallenge.botActing', { name: botName ?? t('botChallenge.opponent') })}
      {caption && <span className={styles.caption}> · <RuleText text={caption} /></span>}</p>
    <label>{t('botChallenge.pace')}
      <select value={pace} onChange={(event) => choosePace(Number(event.target.value))}>
        {paces.map((value) => <option key={value} value={value}>{value}×</option>)}
      </select>
    </label>
    <Button size="sm" onClick={skip}><FastForward size={16} aria-hidden="true" />{t('botChallenge.skip')}</Button>
  </aside>;
  return <aside className={styles.decisions} aria-label={t('botChallenge.botActing', { name: botName ?? t('botChallenge.opponent') })}>
    <header aria-live="polite">
      <p className={styles.acting}><Play size={14} aria-hidden="true" />{t('botChallenge.botActing', { name: botName ?? t('botChallenge.opponent') })}</p>
      {caption && <h2><RuleText text={caption} /></h2>}
    </header>
    <div className={styles.actions}>
      <label>{t('botChallenge.pace')}
        <select value={pace} onChange={(event) => choosePace(Number(event.target.value))}>
          {paces.map((value) => <option key={value} value={value}>{value}×</option>)}
        </select>
      </label>
      <Button onClick={skip}><FastForward size={16} aria-hidden="true" />{t('botChallenge.skip')}</Button>
    </div>
  </aside>;
}

function ResultPanel({ result, frames, busy, error, watch, download, again }: {
  result: ChallengeResult; frames: number; busy: boolean; error?: string; watch(): void; download(): void; again(): void;
}) {
  const t = useT();
  const outcome = result.status === 'ended' ? 'ended' : result.status === 'incomplete' ? 'incomplete'
    : result.winner === 0 ? 'won' : result.winner === 1 ? 'lost' : 'draw';
  return <aside className={styles.decisions} aria-label={t('botChallenge.result')}>
    <header className={styles.result} data-outcome={outcome} aria-live="assertive">
      <h2>{t(`botChallenge.${outcome}`)}</h2>
      {result.turns !== undefined && <p>{t('botChallenge.turns', { count: result.turns })}</p>}
    </header>
    <div className={styles.options}>
      <Button variant="decision" onClick={watch}><Play size={16} aria-hidden="true" />{t('botChallenge.viewReplay')}</Button>
      <Button onClick={download}><Download size={16} aria-hidden="true" />{t('botChallenge.downloadReplay')}</Button>
      <Button variant="quiet" busy={busy} onClick={again}>{t('botChallenge.newGame')}</Button>
    </div>
    <p>{t('botChallenge.replayNote')} {t('botChallenge.frames', { count: frames })}</p>
    {error && <p role="alert">{error}</p>}
  </aside>;
}

function ChallengeSetup({ bot, busy, error, begin }: {
  bot: Bot; busy: boolean; error?: string; begin(body: Start): void;
}) {
  const t = useT();
  const [deckId, setDeckId] = useState('');
  const [deckText, setDeckText] = useState('');
  const [validation, setValidation] = useState('');
  const saved = useQuery({
    queryKey: ['bot-challenge-library'],
    queryFn: async ({ signal }) => {
      try {
        return await request<{ decks: SavedDeck[] }>('/api/playtesting/decks?library=personal', undefined, signal);
      } catch (failure) {
        if (failure instanceof TournamentRequestError && [401, 403].includes(failure.status)) return { decks: [] };
        throw failure;
      }
    },
    gcTime: 0,
    retry: false,
  });
  const decks = saved.data?.decks.filter(({ format }) => format === bot.format) ?? [];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const firstChoice = new FormData(event.currentTarget).get('first');
    const first: 0 | 1 | undefined = firstChoice === '0' ? 0 : firstChoice === '1' ? 1 : undefined;
    const requestOptions = { versionId: bot.versionId, ...(first !== undefined ? { first } : {}) };
    setValidation('');
    if (deckId) {
      begin({ ...requestOptions, deckId });
      return;
    }
    const companionLine = /^Companion[^\S\r\n]*\r?\n([^\r\n]+)\r?\n?/im.exec(deckText);
    const companionEntry = companionLine && deckEntries(DeckSerializer.importDeck(companionLine[1]).cards)[0];
    if (companionLine && companionEntry?.count !== 1) {
      setValidation(t('botChallenge.invalidCompanion'));
      return;
    }
    const parsed = DeckSerializer.importDeck(companionLine ? deckText.replace(companionLine[0], '') : deckText);
    const main = deckEntries(parsed.cards);
    const sideboard = deckEntries(parsed.sideboard);
    const companion = companionEntry?.name;
    if (companion && !sideboard.some((card) => card.name.toLowerCase() === companion.toLowerCase())) {
      sideboard.push({ name: companion, count: 1 });
    }
    if (main.reduce((total, card) => total + card.count, 0) < 60) {
      setValidation(t('botChallenge.invalidMain'));
      return;
    }
    if (sideboard.reduce((total, card) => total + card.count, 0) > 15) {
      setValidation(t('botChallenge.invalidSideboard'));
      return;
    }
    begin({ ...requestOptions, deck: { main, sideboard, ...(companion && { companion }) } });
  }

  return <form className={styles.panel} onSubmit={submit}>
    <h2>{t('botChallenge.chooseDeck')}</h2>
    {!!decks.length && <label>{t('botChallenge.savedDeck')}
      <select value={deckId} onChange={(event) => { setDeckId(event.target.value); setValidation(''); }}>
        <option value="">{t('botChallenge.pasteDeck')}</option>
        {decks.map((deck) => <option key={deck.id} value={deck.id}>{deck.name}</option>)}
      </select>
    </label>}
    {!deckId && <label>{t('botChallenge.deckList')}
      <textarea value={deckText} onChange={(event) => { setDeckText(event.target.value); setValidation(''); }}
        rows={9} maxLength={140_000} spellCheck={false} placeholder={'Deck\n4 Fatal Push\n…\n\nSideboard\n3 Duress'} />
    </label>}
    <div className={styles.actions}>
      <label>{t('botChallenge.startingPlayer')}
        <select name="first" defaultValue="random">
          <option value="random">{t('botChallenge.random')}</option>
          <option value="0">{t('botChallenge.onThePlay')}</option>
          <option value="1">{t('botChallenge.onTheDraw')}</option>
        </select>
      </label>
      <Button type="submit" variant="decision" busy={busy}>{t('botChallenge.start')}</Button>
    </div>
    {(validation || error) && <p role="alert">{validation || error}</p>}
  </form>;
}

function DecisionPanel({ state, botName, disabled, error, choose, undo, undoing }: {
  state: Decision; botName?: string; disabled: boolean; error?: string; choose(option: string, choice: string): void;
  undo?: () => void; undoing: boolean;
}) {
  const t = useT();
  const { context } = state;
  function optionLabel(option: Option, ordinal: number) {
    if (option.mode?.text) return option.mode.text;
    if (option.type === 'ability' && option.card) return t('botChallenge.useAbility', { card: option.card, index: (option.index ?? 0) + 1 });
    if (option.card) return option.card;
    if (option.player) return option.player === 'self' ? t('botChallenge.you') : botName ?? t('botChallenge.opponent');
    if (simpleOptions[option.type]) return t(simpleOptions[option.type]);
    if (typeof option.value === 'string' || typeof option.value === 'number') return String(option.value);
    return t('botChallenge.numberedChoice', { index: (option.index ?? ordinal) + 1 });
  }
  const options = state.options.map((option, ordinal) => {
    const title = optionLabel(option, ordinal);
    const hint = option.mode?.additional_mana_cost || (option.controller === 'opponent' ? botName ?? t('botChallenge.opponent') : undefined);
    return { option, title, hint };
  });
  const optionLabels = new Set<string>();
  const repeated = new Set<string>();
  for (const { title, hint } of options) {
    const label = `${title} ${hint ?? ''}`;
    if (optionLabels.has(label)) repeated.add(label);
    optionLabels.add(label);
  }
  return <aside className={styles.decisions} aria-label={t('botChallenge.yourAction')}>
    <header aria-live="polite"><h2>{t(decisionLabels[state.decision] ?? 'botChallenge.yourAction')}</h2>
      {state.prompt && <p>{state.prompt}</p>}
      {context.source_card && <p><CardPreviewName card={{ name: context.source_card }} /></p>}
      {context.remaining_mana_cost && <p>{t('botChallenge.remainingMana', { cost: context.remaining_mana_cost })}</p>}
      {context.enter_untapped_life != null && !state.prompt && <p>{t('botChallenge.enterUntapped', { count: context.enter_untapped_life })}</p>}
    </header>
    {error && <p role="alert">{error}</p>}
    <div className={styles.options} aria-busy={disabled}>
      {options.map(({ option, title, hint }, ordinal) => <Button key={option.id} disabled={disabled}
        onClick={() => choose(option.id, option.card ? `[[${title}]]` : title)}>
        <span>{title}</span>
        {hint && <small>{hint}</small>}
        {repeated.has(`${title} ${hint ?? ''}`) && <small>{t('botChallenge.numberedChoice', { index: ordinal + 1 })}</small>}
      </Button>)}
    </div>
    {undo && <div className={styles.undo}>
      <Button variant="quiet" disabled={disabled} busy={undoing} onClick={undo}><Undo2 size={16} aria-hidden="true" />{t('botChallenge.undo')}</Button>
      <small>{t('botChallenge.undoHint')}</small>
    </div>}
  </aside>;
}
