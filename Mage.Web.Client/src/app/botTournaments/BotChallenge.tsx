import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { DeckSerializer } from '../../core/decks/DeckSerializer';
import type { DeckCardInfo } from '../../core/decks/types';
import type { GameView } from '../../protocol/generated/views';
import { registerMessages, useT, type MessageKey } from '../i18n';
import messages from '../i18n/en/botTournaments';
import tournamentMessages from '../i18n/en/events';
import { ProjectedBoard, type SpectatorSnapshot } from '../spectator/SpectatorScreen';
import { request, TournamentRequestError } from '../tournaments/tournamentApi';
import { Button } from '../ui/Button';
import { CardPreviewName } from '../ui/CardMarkdown';
import { Dialog } from '../ui/Dialog';
import { PublicBroadcast } from '../ui/usePlayerIdentity';
import { botTournamentPath, ownedBotsApi } from './botTournamentApi';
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
  context: { source_card?: string | null; your_turn?: boolean; remaining_mana_cost?: string; enter_untapped_life?: number };
};
type Finished = { type: 'finished'; status: 'complete' | 'incomplete'; winner: number | null; turns: number };
type Session = { sessionId: string; state: Decision | Finished };
type DeckLine = { name: string; count: number };
type Start = { versionId: string; first?: 0 | 1 } & ({ deckId: string } | { deck: { main: DeckLine[]; sideboard: DeckLine[]; companion?: string } });

const decisionLabels: Record<string, MessageKey> = {
  mulligan: 'botChallenge.mulliganPrompt', priority: 'botChallenge.priorityPrompt',
  target: 'botChallenge.targetPrompt', mana: 'botChallenge.manaPrompt', attackers: 'botChallenge.attackPrompt',
  blockers: 'botChallenge.blockPrompt', cards: 'botChallenge.cardsPrompt', mode: 'botChallenge.modePrompt',
  bottom: 'botChallenge.bottomPrompt', trigger_order: 'botChallenge.triggerPrompt', amount: 'botChallenge.numberPrompt',
};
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

  function receive(response: Session) {
    client.setQueryData(['bot-challenge-session', botId, response.sessionId], response);
    rememberSession(storageKey, response.sessionId);
    setSessionId(response.sessionId);
  }

  function resetSession() {
    rememberSession(storageKey, '');
    setSessionId('');
    setEnding(false);
  }

  const start = useMutation({ mutationFn: (body: Start) => request<Session>(base, body), onSuccess: receive });
  const action = useMutation({
    mutationFn: (body: { id: number; option: string }) => request<Session>(sessionPath + '/action', body),
    onSuccess: receive,
    async onError(error) {
      if (error instanceof TournamentRequestError && error.status === 409) await session.refetch();
    },
  });
  const close = useMutation({
    mutationFn: () => request<{ closed: boolean }>(sessionPath + '/close', {}),
    onSuccess: resetSession,
    onError(error) {
      if (error instanceof TournamentRequestError && [404, 410].includes(error.status)) resetSession();
    },
  });
  const state = session.data?.state;
  const name = bot.data?.name;
  return <main className={state?.type === 'decision' ? styles.playing : styles.page}>
    <header className={styles.header}>
      <Link className={styles.back} to={botTournamentPath}><ArrowLeft size={18} aria-hidden="true" />{t('botCup.return')}</Link>
      <div><h1>{name ? t('botChallenge.title', { name }) : t('botChallenge.titlePending')}</h1>
        {bot.data && <p>{bot.data.format} · {bot.data.archetype}</p>}</div>
      {state?.type === 'decision' && <Button ref={endButton} onClick={() => setEnding(true)}>{t('botChallenge.end')}</Button>}
    </header>
    {state?.type === 'decision' ? <DecisionBoard state={state} sessionId={sessionId} botName={name}
      disabled={action.isPending || session.isFetching || close.isPending} error={action.error?.message}
      choose={(option) => action.mutate({ id: state.id, option })} />
      : state?.type === 'finished' ? <section className={styles.panel} aria-label={t('botChallenge.result')}>
        <h2>{t(state.status === 'incomplete' ? 'botChallenge.incomplete'
          : state.winner === 0 ? 'botChallenge.won' : state.winner === 1 ? 'botChallenge.lost' : 'botChallenge.draw')}</h2>
        <p>{t('botChallenge.turns', { count: state.turns })}</p>
        <div><Button onClick={() => close.mutate()} busy={close.isPending}>{t('botChallenge.newGame')}</Button></div>
        {close.error && <p role="alert">{close.error.message}</p>}
      </section>
      : sessionId ? <section className={styles.panel}>
        {session.error ? <><p role="alert">{session.error.message}</p><div className={styles.actions}>
          <Button onClick={() => void session.refetch()}>{t('cup.retry')}</Button>
          <Button variant="quiet" onClick={resetSession}>{t('botChallenge.chooseDeck')}</Button>
        </div></> : <p role="status">{t('cup.loading')}</p>}
      </section>
      : bot.data ? <ChallengeSetup bot={bot.data} busy={start.isPending} error={start.error?.message} begin={start.mutate} />
      : <section className={styles.panel}>
        {bot.error ? <><p role="alert">{bot.error.message}</p><div><Button onClick={() => void bot.refetch()}>{t('cup.retry')}</Button></div></> : <p role="status">{t('cup.loading')}</p>}
      </section>}
    <Dialog open={ending} onOpenChange={setEnding} title={t('botChallenge.endConfirm')} returnFocusRef={endButton}
      footer={<><Button variant="quiet" onClick={() => setEnding(false)}>{t('cup.cancel')}</Button>
        <Button variant="decision" busy={close.isPending} onClick={() => close.mutate()}>{t('botChallenge.end')}</Button></>}>
      {close.error && <p role="alert">{close.error.message}</p>}
    </Dialog>
  </main>;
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

function DecisionBoard({ state, sessionId, botName, disabled, error, choose }: {
  state: Decision; sessionId: string; botName?: string; disabled: boolean; error?: string; choose(option: string): void;
}) {
  const t = useT();
  const { view, context } = state;
  const humanId = view.myPlayerId ?? view.players?.[0]?.playerId;
  const players = (view.players ?? []).flatMap(({ playerId, name }) => playerId && name
    ? [{ playerId, name, displayName: playerId === humanId ? t('botChallenge.you') : botName }] : []);
  players.sort((a, b) => Number(b.playerId === humanId) - Number(a.playerId === humanId));
  const safeView = { ...view, opponentHands: undefined, watchedHands: undefined };
  const frame: SpectatorSnapshot = { gameId: sessionId, role: 'spectator', status: 'playing', view: safeView,
    players, hands: humanId ? { [humanId]: view.myHand ?? {} } : {}, chat: [], lines: [] };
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
  return <div className={styles.game}>
    <div className={styles.board}><PublicBroadcast.Provider value>
      <ProjectedBoard frame={frame} gameId={sessionId} />
    </PublicBroadcast.Provider></div>
    <aside className={styles.decisions} aria-label={t('botChallenge.yourAction')}>
      <header aria-live="polite"><h2>{t(decisionLabels[state.decision] ?? 'botChallenge.yourAction')}</h2>
        {state.prompt && <p>{state.prompt}</p>}
        {context.source_card && <p><CardPreviewName card={{ name: context.source_card }} /></p>}
        {context.remaining_mana_cost && <p>{t('botChallenge.remainingMana', { cost: context.remaining_mana_cost })}</p>}
        {context.enter_untapped_life != null && !state.prompt && <p>{t('botChallenge.enterUntapped', { count: context.enter_untapped_life })}</p>}
      </header>
      {error && <p role="alert">{error}</p>}
      <div className={styles.options} aria-busy={disabled}>
        {options.map(({ option, title, hint }, ordinal) => <Button key={option.id} disabled={disabled}
          onClick={() => choose(option.id)}>
          <span>{title}</span>
          {hint && <small>{hint}</small>}
          {repeated.has(`${title} ${hint ?? ''}`) && <small>{t('botChallenge.numberedChoice', { index: ordinal + 1 })}</small>}
        </Button>)}
      </div>
    </aside>
  </div>;
}
