import { SpectatorFrame } from '../spectator/SpectatorFrame';
import type { SpectatorFeedEvent } from './spectatorFeed';
import { PlayerNames, usePlayerNames, useRosterNames } from '../ui/usePlayerIdentity';
import { PlayerLabel } from '../ui/PlayerLabel';
import type { AgentModel } from '../ui/agentModel';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Menu } from 'lucide-react';
import { PRIVATE_PLAYTESTING } from '../playtesting';
import { Fragment, lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { GameSession, GameSessionState } from '../../core/game/gameSession';
import { deriveInteraction, type Command } from '../../core/game/interaction';
import { InputLockNotice } from '../ui/InputLockNotice';
import { phaseAt, type PhaseStop } from '../../core/game/phases';
import { commanderDamageTo, commandersByPlayer, type CommanderStatus } from '../../core/game/commander';
import { askedAttacker, defenderChoice, inRange } from '../../core/game/multiplayer';
import { playerDungeon } from '../../core/game/dungeon';
import { parsePayment } from '../../core/game/payment';
import { xLimit } from '../../core/game/announceX';
import { sortHand } from '../../core/game/handOrder';
import { askedAboutCards } from '../../core/game/reveals';
import { revealedInHand } from '../../core/game/revealedHand';
import { delayLabel, isBroadcastDelay } from '../../core/game/broadcastDelay';
import { spectatorHand } from '../../core/game/spectatorHand';
import { matchProgress } from '../../core/game/matchProgress';
import { pregameChoice } from '../../core/game/pregame';
import { offBoardTargets } from '../../core/game/offBoardTargets';
import { NO_OFF_ZONE_HOLD, nextOffZoneHold, offZonePlayables, type OffZoneHold } from '../../core/game/offZonePlayables';
import { predict, withPredictedAttack, withPrediction } from '../../core/game/prediction';
import type { CardView, ChatMessage, GameView, PlayerLook, PlayerView } from '../../protocol/generated/views';
import { rosterOf, sleeveFor, SLEEVE_COLORS, useDecks } from '../stores/decks';
import { EngineBadge } from './EngineBadge';
import { engineOf } from './engine';
import { useT } from '../i18n';
import { useEvents } from '../stores/events';
import { useGames } from '../stores/games';
import { usePlay } from '../stores/play';
import { useAutomation, useSettings } from '../stores/settings';
import { useManaPaymentSettings } from './useManaPaymentSettings';
import { progressionShown } from '../career/progressionEvents';
import { notify } from '../stores/toasts';
import { blockWarning } from '../../core/game/blockRequirements';
import { Button } from '../ui/Button';
import { CardFace } from '../ui/CardFace';
import { Dialog } from '../ui/Dialog';
import { MatPrint } from './MatPrint';
import { SettingsDialog } from '../screens/SettingsDialog';
import { KeyboardShortcuts } from './KeyboardShortcuts';
import { Stitch } from '../ui/Stitch';
import { ActionCluster } from './ActionCluster';
import { AttackGroups } from './AttackGroups';
import { AlwaysAnswerMenu, TriggerOrderOptions } from './AutoAnswer';
import { BetweenGames } from './BetweenGames';
import { Arrows } from './Arrows';
import { DecisionIdleNotice } from './DecisionIdleNotice';
import { stackLeads } from './attackArrows';
import { buildBoard, cardKey, fitRow, type PermanentGroup, type PlayerBoard } from './boardModel';
import { CardDetail } from './CardDetail';
import { Coach } from './Coach';
import { LessonCoach } from './LessonCoach';
import { CardZoom } from './CardZoom';
import { CombatPreview, CombatPreviewMarks } from './CombatPreview';
import { combatPreview } from '../../core/game/combatPreview';
import { DamageAssigner } from './DamageAssigner';
import { damageCorner, useDamageSplit } from './useDamageSplit';
import { EmoteBubbles } from './EmoteBubbles';
import { EmoteButton } from './emotes/EmoteButton';
import { useOpponentVoice } from './useOpponentVoice';
import { setCardMotion, useFlipOrigin } from './flip';
import { GameLog } from './GameLog';
import { SpectatorCommentary, SpectatorCommentaryProvider } from './SpectatorCommentary';
import { ExilePresentationContext, presentExile, selectedExile } from './exilePresentation';
import { RecentActions } from './RecentActions';
import { stackTargetConnections } from './stackTargetArrows';
import { seatAlias, type SeatDisplayNames } from './seatDisplayNames';
import { useMatchZoomKeys } from './matchZoomKeys';
import { Hand } from './Hand';
import './matchMessages';
import { useMatchUi } from './matchUi';
import { promptSourceId } from '../../core/game/promptSource';
import { useGameCues } from './useGameCues';
import { useWarmImages } from './useWarmImages';
import { useAutoCrew } from './useAutoCrew';
import { useAutoDamage } from './useAutoDamage';
import { usePickIdentical, useSkipSingleChoice, useSmartPreselect } from './useAutoChoices';
import { useAttackTarget } from './useAttackTarget';
import { useAttackGroups } from './useAttackGroups';
import { defaultDefender } from '../../core/game/attackTarget';
import { useAutoPay } from './useAutoPay';
import { useAutoPass } from './useAutoPass';
import { useBlockDrag } from './useBlockDrag';
import { useAutoOrder } from './useAutoOrder';
import { Vfx } from './Vfx';
import { CardPicker, ChoicePanel, DungeonViewer, GameOverOverlay, MulliganOverlay, StartingPlayerOverlay, ZoneViewer } from './Overlays';
import { animationTargets, type LandNotice } from './landAnimation';
import { PermanentStack } from './PermanentStack';
import { clothOf, clothStyle } from './playmats';
import { arrowTints, landStyleKey, lookCloth, pairsOf, stampOf, theirClothBox } from './touches';
import { CardStyleContext } from '../ui/cardStyles';
import { LandStyleContext } from '../ui/landStyles';
import { mergeChoices, TokenArtContext, type TokenChoices } from '../ui/tokenArt';
import { useTokenArt } from '../stores/tokenArt';
import { useCosmetics } from '../ui/cosmeticsCatalog';
import { usePlayerLooks } from '../support/supportData';
import { opponentSleeve, playerSleeve } from '../support/supportModel';
import { PracticeTools } from './PracticeTools';
import { QuestTracker } from './QuestTracker';
import { AdviceDialog } from './AdviceDialog';
import { GameReview } from '../review/GameReview';
import { WhatIfDialog } from '../solo/WhatIfDialog';
import { refreshAssists, saveAndLeave, tryTurnAgain, useSoloAssists } from '../solo/soloData';
import { PhaseLadder } from './PhaseLadder';
import { DefenderPicker } from './DefenderPicker';
import { MiniPiles, Piles } from './Piles';
import { PlayerPlate } from './PlayerPlate';
import { PetSpot } from '../pets/PetSpot';
import { SpectatorBar, WatcherCount } from './SpectatorBar';
import { useWatchers } from './useWatchers';
import { Reveals } from './Reveals';
import { useReveals } from './useReveals';
import { StackZone } from './StackZone';
import { Stage } from './Stage';
import { useRightEdge } from './useRightEdge';
import { matchLayout, type MatchLayout, type RowsPlacement } from './matchLayout';
import styles from './MatchStage.module.css';

// what a counted game paid, on the game-over screen (B277); loads only when a game ends
const RewardsBeat = lazy(() => import('../career/RewardsBeat'));

const EMPTY: ReadonlySet<string> = new Set();
const ignore = () => undefined;
const NO_CARDS: readonly CardView[] = [];
const NO_COMMANDERS: readonly CommanderStatus[] = [];
const NO_STOPS: readonly PhaseStop[] = [];
/** stage pixels between your seat and the hand's fan */
const HAND_SEAT_GAP = 24;
/** wide: the quick-emote button beside your seat (48 and its gap); the hand keeps clear of it too */
const EMOTE_BUTTON_ROOM = 58;

/** Attacking and blocking permanents, from the combat groups. */
function combatSets(combat: GameView['combat']) {
  const attacking = new Set<string>();
  const blocking = new Set<string>();
  const links: [string, string][] = [];
  const attacks: [string, string][] = [];
  for (const group of combat ?? []) {
    const attackers = Object.keys(group.attackers ?? {});
    attackers.forEach((id) => attacking.add(id));
    const blockers = Object.keys(group.blockers ?? {});
    // unblocked attackers point at what they attack; blocked ones are tied to their blockers instead
    if (group.defenderId && blockers.length === 0 && !group.isBlocked) attackers.forEach((id) => attacks.push([id, group.defenderId!]));
    for (const blocker of blockers) {
      blocking.add(blocker);
      attackers.forEach((attacker) => links.push([blocker, attacker]));
    }
  }
  return { attacking, blocking, links, attacks };
}

/** The deck being played's token art (ui/tokenArt.ts), over the account's. */
function useMyTokenArt(): TokenChoices | undefined {
  const deckId = usePlay((state) => state.deckId);
  const saved = useDecks((state) => state.saved);
  const account = useTokenArt((state) => state.choices);
  return useMemo(() => mergeChoices(account, saved.find((deck) => deck.id === deckId)?.tokenArt), [account, saved, deckId]);
}

function useSleeves() {
  const deckId = usePlay((state) => state.deckId);
  const sleeves = useDecks((state) => state.sleeves);
  const saved = useDecks((state) => state.saved);
  const starters = useDecks((state) => state.starters);
  return useMemo(() => {
    const deck = rosterOf({ saved, starters }).find((candidate) => candidate.id === deckId);
    const mine = sleeveFor(sleeves, deck);
    return { mine, cover: deck?.cover ?? null };
  }, [deckId, sleeves, saved, starters]);
}

export interface MatchStageProps {
  session: GameSession;
  state: GameSessionState;
  /** replays: the game log as it stood at the moment shown (the stage doesn't join a chat) */
  replayLog?: ChatMessage[];
  /** explicitly authorized replay hands keyed by engine player ID */
  replayHands?: Readonly<Record<string, Readonly<Record<string, CardView>>>>;
  publicSpectator?: { events: readonly SpectatorFeedEvent[]; publicBoardOnly?: boolean };
  reviewLayout?: boolean;
  /** where leaving goes, instead of closing the game and going back to Play */
  onLeave?: () => void;
  leaveLabel?: string;
  /** presentation names chosen by seats, keyed by their engine account name */
  seatDisplayNames?: SeatDisplayNames;
  /** Declared model data from the frame, keyed by engine player ID. */
  seatModels?: Readonly<Record<string, AgentModel>>;
  /** replays: a control printed on a seat beside its life (an agent's line reasoning), keyed by engine player ID */
  plateAccessories?: Readonly<Record<string, ReactNode>>;
}

export function MatchStage(props: MatchStageProps) {
  const formatName = useRosterNames((props.state.view?.players ?? []).map((player) => player.name));
  const { state } = props;
  const visible = state.browserInputLock
    ? { ...state, prompt: null, interaction: deriveInteraction(null, null), prediction: null }
    : state;
  const stage = <MatchBoard key={`${state.gameId}:${state.mode}:${state.playerId}`} {...props} state={visible} publicSpectator={state.mode === 'watch' ? props.publicSpectator : undefined} />;
  return <PlayerNames.Provider value={formatName}>{state.mode === 'watch' && props.publicSpectator
    ? <SpectatorCommentaryProvider gameId={state.gameId} events={props.publicSpectator.events}
        players={state.view?.players ?? []} names={props.seatDisplayNames}>{stage}</SpectatorCommentaryProvider>
    : stage}</PlayerNames.Provider>;
}

function MatchBoard({ session, state, replayLog, replayHands, publicSpectator, reviewLayout, onLeave, leaveLabel, seatDisplayNames, seatModels, plateAccessories }: MatchStageProps) {
  const formatName = usePlayerNames();
  const { view, interaction, playerId, awaitingServer, prediction } = state;
  const mode = state.browserInputLock ? 'observeHuman' : state.mode;
  const { hands: revealedHands, groups: reveals } = useReveals(session, state);
  const t = useT();
  const navigate = useNavigate();
  const animations = useSettings((settings) => settings.settings.animations);
  const autoDismissReveals = useSettings((settings) => settings.settings.autoDismissReveals);
  const autoPay = useSettings((settings) => !PRIVATE_PLAYTESTING && settings.settings.autoPayMana);
  const automation = useAutomation();
  useManaPaymentSettings(session, mode === 'play' && !!playerId && !!view);
  // watching and replays: the broadcast options
  const spectating = mode !== 'play';
  const broadcastDelay = useSettings((settings) => settings.settings.broadcastDelay);
  const hideHands = useSettings((settings) => settings.settings.hideHands);
  const largeZoom = useSettings((settings) => settings.settings.largeZoom);
  const bigZoom = useSettings((settings) => settings.settings.bigZoom);
  const matchSize = useSettings((settings) => settings.settings.matchSize);
  // the browser's zoom keys and a trackpad pinch step the match size: zoom alone cancels out (#147)
  useMatchZoomKeys(!state.browserInputLock);
  useEffect(() => {
    // the session only delays a game being watched; turning the delay off catches up at once
    session.setBroadcastDelay(!publicSpectator && mode === 'watch' && isBroadcastDelay(broadcastDelay) ? broadcastDelay * 1000 : 0);
  }, [session, mode, broadcastDelay, publicSpectator]);
  const viewer = useMatchUi((ui) => ui.viewer);
  const openViewer = useMatchUi((ui) => ui.openViewer);
  const exile = useMemo(() => presentExile(view), [view]);
  const viewerCards = viewer?.exile ? selectedExile(exile, viewer.exile) : viewer?.cards ?? NO_CARDS;
  const deckSleeves = useSleeves();
  const catalog = useCosmetics((cosmetics) => cosmetics.byKey);
  const [holding, setHolding] = useState(false);
  const fullControl = useSettings((settings) => settings.fullControl);
  const setFullControl = useSettings((settings) => settings.setFullControl);
  const setTurnStops = useSettings((settings) => settings.setTurnStops);
  const currentTurn = view?.turn ?? 0;
  const turnKey = `${state.gameId}:${state.rollbackRevision ?? 0}:${currentTurn}:${view?.activePlayerId ?? ''}`;
  const myTurn = !spectating && !!playerId && view?.activePlayerId === playerId;
  const [stopState, setStopState] = useState<{ turnKey: string; stops: readonly PhaseStop[] } | null>(null);
  const turnStops = stopState?.turnKey === turnKey && !state.gameOver ? stopState.stops : NO_STOPS;
  useEffect(() => {
    if (state.browserInputLock || publicSpectator) return;
    if (turnStops !== NO_STOPS) setTurnStops({ side: myTurn ? 'yourTurn' : 'opponentTurn', stops: turnStops });
    else setTurnStops(null);
  }, [myTurn, setTurnStops, turnStops, state.browserInputLock, publicSpectator]);
  useEffect(() => publicSpectator || state.browserInputLock ? undefined : () => setTurnStops(null), [setTurnStops, state.browserInputLock, publicSpectator]);
  const toggleStops = (keys: readonly PhaseStop[]) => {
    const remove = keys.some((stop) => turnStops.includes(stop));
    const remaining = turnStops.filter((stop) => !keys.includes(stop));
    setStopState({ turnKey, stops: remove ? remaining : [...remaining, ...keys] });
  };
  // full control lasts for the match on screen, as on Arena
  useEffect(() => publicSpectator || state.browserInputLock ? undefined : () => useSettings.getState().setFullControl(false), [state.browserInputLock, publicSpectator]);
  // Arena's pass turn (">>"): set for one turn of one game, so it ends by itself when the next turn begins
  const [passTurnAt, setPassTurnAt] = useState<{ gameId: string; turn: number } | null>(null);
  const passTurn = !!passTurnAt && passTurnAt.gameId === state.gameId && passTurnAt.turn === (view?.turn ?? 0) && !state.gameOver;
  const onPassTurn = useCallback((on: boolean) => {
    if (!on) {
      setPassTurnAt(null);
      return;
    }
    setPassTurnAt({ gameId: state.gameId, turn: session.getState().view?.turn ?? 0 });
    // passing the turn is the opposite of full control: Arena drops it
    useSettings.getState().setFullControl(false);
  }, [session, state.gameId]);
  const onFullControl = useCallback((on: boolean) => {
    if (on) setPassTurnAt(null);
    setFullControl(on);
  }, [setFullControl]);

  useEffect(() => setCardMotion(animations), [animations]);
  useLayoutEffect(() => {
    if (state.rollbackRevision) useMatchUi.setState({ viewer: null, zoom: null, detail: null });
  }, [state.rollbackRevision]);
  // a new game starts with a clean table
  useEffect(() => () => useMatchUi.setState({ zoom: null, dragging: null, viewer: null, logOpen: false, detail: null, sourceHover: null, stackFocus: null, promptSource: null }), []);

  // a click's likely outcome (a land tapped for mana) shows at once; the server's next view replaces it
  const board = useMemo(() => buildBoard(withPrediction(view, prediction), playerId), [view, prediction, playerId]);
  // the dungeons players venture into: the "which room next" panel reads mine, the dungeon pile opens anyone's
  const myDungeon = useMemo(() => playerDungeon(board.me?.player), [board.me?.player]);
  const dungeonOf = useMatchUi((ui) => ui.dungeonOf);
  const openDungeon = useMatchUi((ui) => ui.openDungeon);
  const shownDungeonPlayer = dungeonOf ? board.players.get(dungeonOf) ?? null : null;
  const shownDungeon = useMemo(() => playerDungeon(shownDungeonPlayer), [shownDungeonPlayer]);
  // combat damage is split on the creatures themselves: clicking one adds a point of damage to it
  const damageSplit = useDamageSplit(interaction, view);
  const clickable = useMemo(
    () => new Set(damageSplit ? damageSplit.assignment.recipients.map((recipient) => recipient.id) : interaction.clickable.keys()),
    [interaction.clickable, damageSplit],
  );
  const combat = view?.combat;
  const combatNow = useMemo(() => combatSets(combat), [combat]);
  const { blocking, links, attacks } = combatNow;
  const leads = useMemo(() => stackLeads([board.me, ...board.opponents]), [board.me, board.opponents]);
  // a creature declared as an attacker steps forward before the server confirms it
  const attacking = useMemo(() => withPredictedAttack(combatNow.attacking, prediction), [combatNow.attacking, prediction]);
  const chosen = useMemo(() => withPredictedAttack(interaction.selected, prediction), [interaction.selected, prediction]);
  const pending = prediction?.id ?? null;
  const sortedHand = useSettings((settings) => settings.settings.sortHand);
  const hand = useMemo(() => {
    const cards = Object.values(view?.myHand ?? {});
    return sortedHand ? sortHand(cards) : cards;
  }, [view?.myHand, sortedHand]);
  // cards played from exile or a graveyard (an adventurer, flashback) join the hand while they can be played
  const liveOffZone = useMemo(() => (interaction.mode === 'priority' ? offZonePlayables(view, clickable) : null), [interaction.mode, view, clickable]);
  const [lastOffZone, setLastOffZone] = useState<OffZoneHold>(NO_OFF_ZONE_HOLD);
  const offZoneHold = useMemo(() => nextOffZoneHold(lastOffZone, liveOffZone, view), [lastOffZone, liveOffZone, view]);
  if (offZoneHold !== lastOffZone) setLastOffZone(offZoneHold);
  const offZone = useMemo(() => offZonePlayables(view, offZoneHold.ids), [view, offZoneHold]);
  const handAndPlayables = useMemo(() => (offZone.length > 0 ? [...hand, ...offZone.map((entry) => entry.card)] : hand), [hand, offZone]);
  const fromZone = useMemo(() => new Map(offZone.map((entry) => [entry.card.id!, entry.zone])), [offZone]);
  const offZoneInHand = useMemo(() => new Set(offZone.map((entry) => cardKey(entry.card))), [offZone]);
  // watching: the seat's hand, if its player lets us see it, and only backs while hands are hidden for the broadcast
  // (a replay of one's own game shows the hand that was held, as before)
  const seatHand = useMemo(
    () => {
      if (publicSpectator?.publicBoardOnly) return spectatorHand(view, board.me?.player, true);
      if (publicSpectator) return { cards: Object.values(replayHands?.[board.me?.player.playerId ?? ''] ?? {}), faceDown: false };
      if (mode === 'observeHuman') return { cards: hand, faceDown: false };
      return spectating ? spectatorHand(view, board.me?.player, mode === 'watch' && hideHands) : null;
    },
    [spectating, mode, hand, view, board.me?.player, hideHands, publicSpectator, replayHands],
  );
  const stack = useMemo(() => Object.values(view?.stack ?? {}), [view?.stack]);

  const manaPayment = useAutoPay(session, state, board.me?.isMe ? board.me : null, autoPay && !fullControl && mode === 'play', {
    hybrid: automation.autoPayHybrid,
    anyColor: automation.autoPayAnyColor,
    painful: automation.autoPayPainful,
    afterX: automation.autoPayX,
  });
  const stopManaPayment = manaPayment.stop;

  // the declare-blockers prompt whose blocks were warned about, and why (a second press sends them anyway)
  const [blockWarned, setBlockWarned] = useState<{ prompt: unknown; text: string } | null>(null);
  const onCommand = useCallback((command: Command) => {
    // Cancel on a payment is never dropped: auto-pay keeps a tap with the server most of the time
    if (command.type === 'boolean' && !command.value && session.getState().interaction.mode === 'payMana') {
      stopManaPayment();
      session.cancelPayment();
      return;
    }
    // one answer per question: while the server works on the last one, further answers are dropped
    if (command.type !== 'action' && session.getState().awaitingServer) return;
    // blocks that leave a "must be blocked if able" attacker unblocked are not sent on the first press
    const current = session.getState();
    const asked = current.interaction.prompt;
    if (command.type === 'boolean' && command.value && current.interaction.mode === 'declareBlockers'
      && asked?.kind === 'declareBlockers' && blockWarned?.prompt !== asked) {
      const unblocked = blockWarning(current.view, asked);
      if (unblocked) {
        setBlockWarned({ prompt: asked, text: t('match.block.mustBeBlocked', { name: unblocked.name || t('match.block.anAttacker') }) });
        return;
      }
    }
    if (command.type === 'action' && (command.action === 'HOLD_PRIORITY' || command.action === 'UNHOLD_PRIORITY')) {
      setHolding(command.action === 'HOLD_PRIORITY');
    }
    void session.respond(command).catch(() => undefined);
  }, [session, t, blockWarned, stopManaPayment]);
  const onResend = useCallback(() => void session.resend().catch(() => undefined), [session]);
  const onResync = useCallback(() => {
    void session.resync().then((resent) => {
      if (!resent) notify('Nothing to answer', "The game isn't waiting for you. It goes on as soon as the server is ready.");
    });
  }, [session]);
  // The ability/color prompt has no source id; keep the card through consecutive choices.
  const [choiceSource, setChoiceSource] = useState<string | null>(null);
  useEffect(() => session.store.subscribe((next) => {
    const kind = next.prompt?.kind;
    if (!next.awaitingServer && kind !== 'chooseAbility' && kind !== 'chooseChoice') setChoiceSource(null);
  }), [session]);
  // the blocker just chosen: the server's follow-up question ("Select attacker to block") doesn't say which it is
  const [lastBlocker, setLastBlocker] = useState<string | null>(null);
  // likewise the attacker, when the server asks what it attacks
  const [lastAttacker, setLastAttacker] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const onClick = useCallback((id: string) => {
    const recipient = damageSplit?.assignment.recipients.findIndex((candidate) => candidate.id === id) ?? -1;
    if (damageSplit && recipient >= 0) {
      if (!session.getState().awaitingServer) damageSplit.add(recipient);
      return;
    }
    if (session.getState().interaction.mode === 'declareBlockers') setLastBlocker(id);
    if (session.getState().interaction.mode === 'declareAttackers') setLastAttacker(id);
    // what the click will likely do shows at once (prediction.ts), until the server's answer
    const { view: current, interaction: now } = session.getState();
    if (session.click(id, predict(current, now, id))) setChoiceSource(id);
  }, [session, damageSplit]);

  const blockDrop = useBlockDrag(session, state);
  const onBlockDrop = useCallback((blockerId: string, attackerId: string) => {
    setLastBlocker(blockerId);
    return blockDrop(blockerId, attackerId);
  }, [blockDrop]);

  const myId = board.me?.player.playerId ?? null;
  const revealedOwnIds = useMemo(() => new Set(revealedInHand(revealedHands, myId ?? undefined).map((card) => card.cardId ?? card.id!)), [revealedHands, myId]);
  usePickIdentical(session, state, automation.pickIdentical && mode === 'play');
  useSmartPreselect(session, state, myId, automation.smartPreselect && mode === 'play');
  const attackDrop = useAttackTarget(session, state, myId, automation.attackPlayerByDefault && mode === 'play');
  const attackMany = useAttackGroups(session, state, mode === 'play' && !state.gameOver);
  const commanders = useMemo(() => commandersByPlayer(view), [view]);
  const damageTaken = useCallback(
    (player: PlayerView) => commanderDamageTo(player, commanders).map((hit) => ({ name: hit.commander.name, amount: hit.amount })),
    [commanders],
  );
  useWarmImages(view);
  useAutoCrew(session, state, board.me?.isMe ? board.me : null, automation.autoCrew && mode === 'play');
  useSkipSingleChoice(session, state, automation.skipSingleChoice && mode === 'play');
  useAutoDamage(session, state, mode === 'play' ? damageSplit : null, { plain: automation.autoAssignDamage, trample: automation.autoAssignTrample });
  // holding priority means the player wants every stop
  const autoPassing = useAutoPass(session, state, mode === 'play' && !holding, passTurn && mode === 'play', turnStops);
  useGameCues(state, myId, !!autoPassing);
  useAutoOrder(session, state);
  // the players' own looks (servers with accounts), refreshed during the match so late uploads reach every seat
  const playerNames = (view?.players ?? []).map((player) => player.name).join('\n');
  const looks = usePlayerLooks(publicSpectator ? [] : playerNames.split('\n'), true);
  const lookOf = useCallback((player: PlayerView | undefined): PlayerLook | undefined => (player?.name ? looks[player.name.trim().toLowerCase()] ?? undefined : undefined), [looks]);
  const mine = board.me?.isMe ? deckSleeves.mine : playerSleeve(lookOf(board.me?.player), deckSleeves.mine);
  const sleeves = useMemo(() => ({
    ...deckSleeves, mine,
    theirs: SLEEVE_COLORS.find((color) => color !== mine.toLowerCase() && color !== SLEEVE_COLORS[0]) ?? SLEEVE_COLORS[2],
  }), [deckSleeves, mine]);
  const theirSleeves = useMemo(
    () => {
      void catalog;
      return new Map(board.opponents.map((opponent) => [opponent.player.playerId!, opponentSleeve(lookOf(opponent.player), mine, sleeves.theirs)]));
    },
    [board.opponents, lookOf, mine, sleeves.theirs, catalog],
  );
  const sleeveOf = useCallback(
    (card: CardView) => (card.controllerId && card.controllerId !== myId ? theirSleeves.get(card.controllerId) ?? sleeves.theirs : sleeves.mine),
    [myId, sleeves, theirSleeves],
  );
  const originOf = useCallback((card: CardView) => (card.controllerId && card.controllerId !== myId ? `hand:${card.controllerId}` : undefined), [myId]);

  // games inside an event lead back to the event; others back to Play
  const eventId = useEvents((events) => events.currentTournamentId);
  const returnPath = usePlay((play) => play.returnPath);
  // Career matches come back through their rewards (the return path); any other counted game shows what it paid on
  // the way out too, unless the player hid progression (B265, B312)
  const career = !!returnPath?.startsWith('/career');
  // the Rust host plays its games itself, with its own practice tools, advice and saves; a Career game never goes
  // to it, so its counted hints and take-back stay Java's
  const rustGame = engineOf(view) === 'rust';
  const vsAi = board.opponents.length > 0 && board.opponents.every((opponent) => opponent.player.isHuman === false);
  useOpponentVoice(state, myId, career);
  const rewardsAfter = mode === 'play' && !!state.gameOver && !eventId && !career
    && !(vsAi && usePlay.getState().lastOptions.practice) && progressionShown();
  // a match against people (not in an event or Career) was found on Tables, and leads back there
  const vsPeople = mode === 'play' && !eventId && !career && board.opponents.length > 0 && !vsAi;
  const exit = useCallback((rewards: boolean) => {
    if (onLeave) {
      onLeave();
      return;
    }
    useGames.getState().close(state.gameId);
    const back = eventId ? `/event/${eventId}` : vsPeople ? '/tables' : returnPath ?? '/';
    navigate(rewards ? `/career/rewards?game=${encodeURIComponent(state.gameId)}&back=${encodeURIComponent(back)}` : back);
  }, [navigate, state.gameId, eventId, returnPath, onLeave, vsPeople]);
  // the rewards beat shows on the game-over screen itself (B277): leaving goes straight back, Details opens the screen
  const leave = useCallback(() => exit(false), [exit]);
  const deckId = usePlay((play) => play.deckId);
  // players see who is watching them too
  const watchers = useWatchers(state.gameId, mode === 'play' && !state.gameOver);
  // between games of a match the server deals the next game by itself: show the score, not a way out
  const betweenGames = useMemo(() => {
    const progress = mode === 'play' ? matchProgress(state.endInfo) : null;
    return progress && !progress.over ? progress : null;
  }, [mode, state.endInfo]);
  const playAgain = useCallback(() => {
    const { lastOptions } = usePlay.getState();
    exit(false);
    if (deckId) void usePlay.getState().playVsAi(deckId, lastOptions);
  }, [exit, deckId]);

  // the arrow starts at the spell being cast (top of the stack) while it chooses targets
  const choosingTargets = interaction.mode === 'target' && !awaitingServer;
  const arrowSource = stack[0]?.id ?? null;
  const arrowTargets = useMemo(() => {
    if (choosingTargets) return [...interaction.selected];
    return [];
  }, [choosingTargets, interaction.selected]);
  const stackFocus = useMatchUi((ui) => ui.stackFocus);
  const stackTargets = useMemo(() => stackTargetConnections(stack, view, stackFocus, interaction.selected, choosingTargets ? arrowSource : null), [stack, view, stackFocus, interaction.selected, choosingTargets, arrowSource]);

  const prompt = interaction.prompt;
  // the permanent a question is asked for stays marked while it's open (#227)
  const promptSource = useMemo(() => (awaitingServer ? null : promptSourceId(prompt)), [awaitingServer, prompt]);
  useEffect(() => useMatchUi.setState({ promptSource }), [promptSource]);
  const targeting = interaction.mode === 'target' && !awaitingServer;
  // the decision corner names the blocker when the server asks which attacker it blocks
  // while paying: what is still owed, and for what
  const payment = useMemo(() => (interaction.mode === 'payMana' && prompt?.kind === 'playMana' ? parsePayment(prompt) : null), [interaction.mode, prompt]);
  const cornerInteraction = useMemo(() => {
    if (interaction.mode === 'priority' && interaction.mainButton) {
      const next = phaseAt(view?.step)?.next;
      const label = next && Object.keys(view?.stack ?? {}).length === 0
        ? t('match.hud.go', { phase: t(`match.phase.${next}`) })
        : t('match.hud.pass');
      return { ...interaction, mainButton: { ...interaction.mainButton, label } };
    }
    if (damageSplit) return damageCorner(interaction, damageSplit);
    if (payment?.cost && !(prompt?.kind === 'playMana' && prompt.isX)) {
      return { ...interaction, headline: payment.sourceName ? `Pay ${payment.cost} for ${payment.sourceName}` : `Pay ${payment.cost}` };
    }
    // attackers go at the player on a click, so say how to send one at a planeswalker or battle instead
    if (interaction.mode === 'declareAttackers' && automation.attackPlayerByDefault && attackDrop.targets.size > 0) {
      return { ...interaction, headline: `${interaction.headline}. Drag one onto a planeswalker or battle to attack it` };
    }
    if (interaction.mode !== 'target' || !/attacker to block/i.test(prompt?.text ?? '') || !lastBlocker) return interaction;
    const blocker = board.me?.front.flatMap((group) => group.members).find((card) => card.id === lastBlocker);
    return blocker ? { ...interaction, headline: `Which attacker does ${blocker.name} block?` } : interaction;
  }, [interaction, prompt, board.me, lastBlocker, damageSplit, payment, automation.attackPlayerByDefault, attackDrop.targets, view?.step, view?.stack, t]);
  const pregame = !view?.step;
  const handIds = useMemo(() => new Set(hand.map((card) => card.id!)), [hand]);
  // the server names the pre-game choices (who starts, the London mulligan's bottom cards); older servers are recognized
  // by what can be chosen
  const pregamePick = useMemo(
    () => (interaction.mode === 'target' ? pregameChoice(prompt, { pregame, clickable, handIds, playerIds: board.players }) : null),
    [interaction.mode, prompt, pregame, clickable, handIds, board.players],
  );
  // London mulligan: choose cards from the opening hand to put on the bottom
  const choosingFromHand = pregamePick === 'mulliganBottom';
  // a target among graveyard or exiled cards (the server sends only their ids): those zones aren't on the board
  const offBoard = useMemo(
    () => (interaction.mode === 'target' && !pregamePick ? offBoardTargets(view, clickable) : null),
    [interaction.mode, pregamePick, view, clickable],
  );
  const landAnimation = useMemo(() => awaitingServer ? null : animationTargets(prompt, view, clickable), [awaitingServer, prompt, view, clickable]);
  const pickerCards = interaction.mode === 'pickCards' && prompt?.kind === 'target' && prompt.cards
    ? Object.values(prompt.cards)
    : choosingFromHand ? hand : offBoard ?? landAnimation?.lands;
  const canAct = mode === 'play' && !state.gameOver;
  const combatEstimate = useMemo(() => canAct && (interaction.mode === 'declareAttackers' || interaction.mode === 'declareBlockers') ? combatPreview(view) : null, [canAct, interaction.mode, view]);
  // several opponents: the server asks what each attacker attacks
  const defenders = useMemo(() => (canAct && !awaitingServer ? defenderChoice(prompt, view) : null), [canAct, awaitingServer, prompt, view]);
  const attackerName = useMemo(() => {
    const forced = /\(([^)]+)\)\s*$/.exec(prompt?.text ?? '')?.[1];
    if (forced) return forced;
    // the creature the question is about: the one just clicked, or one put onto the battlefield attacking
    return defenders ? askedAttacker(view, myId, lastAttacker)?.name ?? null : null;
  }, [prompt, defenders, view, myId, lastAttacker]);
  // a yes/no question about cards an effect just looked at ("you may put a land from among them..."): show them
  const askCards = useMemo(() => (canAct ? askedAboutCards(prompt, reveals)?.cards ?? null : null), [canAct, prompt, reveals]);
  // announcing X: what the player could pay, when the server sets no limit
  const announceLimit = useMemo(() => (prompt?.kind === 'amount' ? xLimit(prompt, view, myId) : null), [prompt, view, myId]);
  // a concession takes effect when the player holding priority passes: name them while it is pending
  const enginePriorityName = (view?.players ?? []).find((player) => player.hasPriority && player.playerId !== myId)?.name
    ?? (view?.priorityPlayerName !== board.me?.player.name ? view?.priorityPlayerName ?? null : null);
  const displayName = (engineName?: string | null) => engineName == null ? undefined : formatName(engineName, seatAlias(engineName, seatDisplayNames));
  const graveyards = new Map<string, { id: string; label: string }>();
  if (pickerCards) {
    for (const player of view?.players ?? []) {
      if (!player.graveyard || !player.playerId) continue;
      const seat = {
        id: player.playerId,
        label: player.playerId === myId
          ? t('match.graveyard.mine')
          : t('match.graveyard.theirs', { name: displayName(player.name) ?? t('match.graveyard.unknownPlayer') }),
      };
      for (const [id, card] of Object.entries(player.graveyard)) graveyards.set(card.id ?? id, seat);
    }
  }
  const priorityName = displayName(enginePriorityName) ?? null;
  let priorityLabel: string | null = null;
  if (interaction.mode === 'declareAttackers') priorityLabel = t('match.hud.attackers');
  else if (interaction.mode === 'declareBlockers') priorityLabel = t('match.hud.blockers');
  else if (interaction.mode === 'priority' && !awaitingServer) priorityLabel = t(myTurn ? 'match.hud.priority' : 'match.hud.canRespond');
  else if (priorityName) priorityLabel = t('match.hud.waiting', { name: priorityName });
  const choosingStarter = pregamePick === 'startingPlayer';
  // one decision, one set of controls: an overlay owns the choice while it's open
  const overlayOpen = (interaction.mode === 'mulligan' || choosingStarter || !!pickerCards || interaction.mode === 'panel') && !awaitingServer;
  const phaseLadder = (
    <PhaseLadder
      step={view?.step}
      myTurn={myTurn}
      turn={currentTurn}
      activeName={spectating ? displayName(view?.activePlayerName) : null}
      priorityLabel={!spectating && view?.step ? priorityLabel : null}
      stops={turnStops}
      onToggleStop={canAct && !overlayOpen ? toggleStops : undefined}
    />
  );
  const handHidden = (interaction.mode === 'mulligan' || choosingStarter || !!pickerCards) && !awaitingServer;
  // a choice among cards in hand (discard, reveal...): eligible cards take the decision edge
  const choosingInHand = interaction.mode === 'target' && !pickerCards && [...clickable].some((id) => handIds.has(id));
  const opponentIds = useMemo(() => board.opponents.map((opponent) => opponent.player.playerId!), [board.opponents]);
  const matCloth = useSettings((state) => state.settings.matCloth);
  const matArt = useSettings((state) => state.settings.matArt);
  const matCard = useSettings((state) => state.settings.matCard);
  const myCloth = board.me?.isMe ? clothOf(matCloth) : lookCloth(lookOf(board.me?.player)) ?? clothOf(matCloth);
  const matStyle = clothStyle(myCloth);
  const myArt = matArt === 'none' ? null : matArt === 'card' ? matCard : sleeves.cover;
  const opponentArt = useMemo(() => board.opponents.map((opponent) => {
    const permanent = opponent.front[0]?.lead ?? opponent.back.find((group) => !(group.lead.cardTypes ?? []).includes('LAND'))?.lead;
    return permanent?.expansionSetCode && permanent.cardNumber
      ? { setCode: permanent.expansionSetCode, cardNumber: permanent.cardNumber, name: permanent.name }
      : null;
  }), [board.opponents]);
  // what the players earned for the table (touches.ts): opponents' cloths, arrow colors, stamps and land
  // styles. The lookups read the cosmetics catalog, so they run again when it arrives.
  const seated = useMemo(() => [board.me, ...board.opponents].filter((one): one is PlayerBoard => !!one), [board.me, board.opponents]);
  const theirCloths = useMemo(() => {
    void catalog;
    return board.opponents.map((opponent) => lookCloth(lookOf(opponent.player)));
  }, [catalog, board.opponents, lookOf]);
  const arrowTint = useMemo(() => {
    void catalog;
    return arrowTints(seated.map((one) => ({ look: lookOf(one.player), permanents: Object.keys(one.player.battlefield ?? {}) })));
  }, [catalog, seated, lookOf]);
  // keyed by text, so a new game view doesn't hand the effects and every card a new lookup (the catalog arriving
  // changes the text)
  const landKey = seated.map((one) => `${one.player.playerId}=${landStyleKey(lookOf(one.player)) ?? ''}`).join(',');
  // token art: each player's chosen token pictures, mine from this browser (with the deck's), others' from their look
  const myTokenArt = useMyTokenArt();
  const tokenKey = JSON.stringify(seated.map((one) => [
    one.player.playerId,
    one === board.me && board.me.isMe ? myTokenArt ?? null : mergeChoices(lookOf(one.player)?.tokens, lookOf(one.player)?.deckTokens) ?? null,
  ]));
  const tokenArtOf = useMemo(() => {
    const byPlayer = new Map<string, TokenChoices>();
    for (const [id, choices] of JSON.parse(tokenKey) as [string, TokenChoices | null][]) if (choices) byPlayer.set(id, choices);
    return byPlayer.size > 0 ? (playerId: string) => byPlayer.get(playerId) : null;
  }, [tokenKey]);
  const landStyleOf = useMemo(() => {
    const lands = pairsOf(landKey);
    return lands.size > 0 ? (playerId: string) => lands.get(playerId) : null;
  }, [landKey]);
  // card styles (capsule machines): each player's worn paintings, keyed by text like the land styles
  const cardStylesSetting = useSettings((state) => state.settings.cardStyles);
  const styleKey = JSON.stringify(seated.map((one) => [
    one.player.playerId,
    cardStylesSetting === 'mine' && !(one === board.me && board.me.isMe) ? null : lookOf(one.player)?.cardStyles ?? null,
  ]));
  const cardStylesOf = useMemo(() => {
    const byPlayer = new Map<string, Record<string, string>>();
    for (const [id, worn] of JSON.parse(styleKey) as [string, Record<string, string> | null][]) if (worn) byPlayer.set(id, worn);
    return (playerId: string) => byPlayer.get(playerId);
  }, [styleKey]);
  const stamps = useMemo(() => {
    void catalog;
    return {
      mine: board.me?.isMe ? stampOf(lookOf(board.me.player)) : null,
      theirs: board.opponents.length === 1 ? stampOf(lookOf(board.opponents[0].player)) : null,
    };
  }, [catalog, board.me, board.opponents, lookOf]);

  const [plateRef, plateRight] = useRightEdge();
  // quick emotes (B298): players only, at their own seat
  const emotes = mode === 'play' && !!board.me?.isMe;

  const stage = (
    // basic lands show their players' land styles anywhere on the stage (B301, ui/landStyles.ts)
    <LandStyleContext.Provider value={landStyleOf}><TokenArtContext.Provider value={tokenArtOf}><CardStyleContext.Provider value={cardStylesOf}><ExilePresentationContext.Provider value={exile}><Stage style={matStyle} contained={mode === 'replay' || !!publicSpectator || !!state.browserInputLock}>
      {(stage) => {
        // the stage widens with the window and the field takes the extra width; a portrait window gets the tall layout
        // "Match size" grows the creatures and the hand for a laptop screen (#147)
        const layout = matchLayout(stage, matchSize);
        return (
          <div className={styles.layout} data-payment-panel={payment ? '' : undefined} style={{ ['--seam' as string]: `${layout.seam}px`, ['--hand-raise' as string]: `${layout.handRaise}px` }}>
            {emotes && <EmoteButton gameId={state.gameId} placement="toolbar" />}
            {/* an opponent's own cloth dyes their half of the table (B295); several opponents dye their columns */}
            {theirCloths.map((cloth, index) => cloth && (
              <div
                key={board.opponents[index]?.player.playerId ?? index}
                className={theirCloths.length === 1 ? styles.theirCloth : styles.theirClothColumn}
                style={theirClothBox(cloth, theirCloths.length === 1 ? null : layout.them(index, theirCloths.length))}
                aria-hidden="true"
              />
            ))}
            <div className={styles.mat} aria-hidden="true" />
            {/* each half carries its player's deck art, printed faintly into the mat (in their cloth's dye) */}
            {board.opponents.map((opponent, index) => {
              const column = layout.them(index, board.opponents.length);
              return (
                <div key={opponent.player.playerId} className={styles.printTheirs} style={{
                  ...(theirCloths[index] ? clothStyle(theirCloths[index]) : {}),
                  ...(board.opponents.length > 1 ? { left: column.left, width: column.width, right: 'auto' } : {}),
                }}>
                  <MatPrint cloth={theirCloths[index]} card={opponentArt[index]} enabled={matArt !== 'none'} />
                </div>
              );
            })}
            <div className={styles.printMine}><MatPrint cloth={myCloth} card={myArt} enabled={matArt !== 'none'} chosenCard={matArt === 'card'} /></div>
            <div className={styles.seam} aria-hidden="true" />
            {/* under the hand and the controls, over the mat */}
            <Stitch inset={10} radius={22} zIndex={2} />

            {board.opponents.map((opponent, index) => (
              <OpponentSide
                key={opponent.player.playerId}
                board={opponent}
                index={index}
                count={board.opponents.length}
                sleeve={theirSleeves.get(opponent.player.playerId!) ?? sleeves.theirs}
                displayName={seatAlias(opponent.player.name ?? '', seatDisplayNames)}
                modelInfo={seatModels?.[opponent.player.playerId ?? '']}
                accessory={plateAccessories?.[opponent.player.playerId ?? '']}
                look={lookOf(opponent.player)}
                handCount={opponent.player.handCount ?? 0}
                liveHand={!!publicSpectator}
                replayHand={publicSpectator || mode === 'replay' || mode === 'play' ? replayHands?.[opponent.player.playerId ?? ''] : undefined}
                revealed={revealedInHand(revealedHands, opponent.player.playerId)}
                clickable={clickable}
                selected={interaction.selected}
                attacking={attacking}
                targeting={targeting}
                animationNotices={landAnimation?.notices}
                blocking={blocking}
                onClick={onClick}
                pending={pending}
                deciding={!!opponent.player.hasPriority && interaction.mode === 'waiting'}
                layout={layout}
                commanders={commanders.get(opponent.player.playerId!) ?? NO_COMMANDERS}
                commanderDamage={damageTaken(opponent.player)}
                outOfRange={!inRange(view, myId, opponent.player.playerId!)}
              />
            ))}

            {board.me && (
              <>
                <Battlefield board={board.me} sleeve={sleeves.mine} clickable={clickable} selected={chosen} attacking={attacking} blocking={blocking} targeting={targeting} animationNotices={landAnimation?.notices} onClick={onClick} pending={pending} onBlockDrop={interaction.mode === 'declareBlockers' && canAct ? onBlockDrop : interaction.mode === 'declareAttackers' && canAct ? attackDrop.onDrop : undefined} dropTargets={interaction.mode === 'declareAttackers' ? attackDrop.targets : undefined} place={layout.me} />
                <div ref={plateRef} className={styles.myPlate} style={layout.myPlate}>
                  <PlayerPlate bubbleSide="lower"
                    player={board.me.player}
                    displayName={seatAlias(board.me.player.name ?? '', seatDisplayNames)}
                    modelInfo={seatModels?.[board.me.player.playerId ?? '']}
                    handCount={board.me.player.handCount ?? undefined}
                    accessory={plateAccessories?.[board.me.player.playerId ?? '']}
                    isMe={board.me.isMe}
                    sleeve={sleeves.mine}
                    look={lookOf(board.me.player)}
                    targetable={clickable.has(board.me.player.playerId!)}
                    selected={interaction.selected.has(board.me.player.playerId!)}
                    deciding={canAct && interaction.mode !== 'waiting'}
                    onClick={() => onClick(board.me!.player.playerId!)}
                    toPay={canAct && !awaitingServer ? payment?.cost : null}
                    payable={canAct ? clickable : undefined}
                    onPay={onClick}
                    commanderDamage={damageTaken(board.me.player)}
                  />
                  {lookOf(board.me.player)?.pet && (
                    <div className={styles.myPet}>
                      <PetSpot pet={lookOf(board.me.player)?.pet} owner={displayName(board.me.player.name) ?? ''} isMe={board.me.isMe} />
                    </div>
                  )}
                  {emotes && <EmoteButton gameId={state.gameId} />}
                </div>
                <div className={styles.myPiles} style={layout.myPiles}>
                  <Piles
                    player={board.me.player}
                    sleeve={sleeves.mine}
                    isMe={board.me.isMe}
                    commanders={myId ? commanders.get(myId) : undefined}
                    clickable={canAct ? clickable : undefined}
                    onCast={onClick}
                    inHand={offZoneInHand}
                  />
                </div>
              </>
            )}

            <Reveals key={state.rollbackRevision} groups={reveals} myPlayerId={myId} opponentIds={opponentIds} autoDismiss={autoDismissReveals} />
            <StackZone items={stack} view={view} presentation={publicSpectator ? 'broadcast' : 'table'} seatDisplayNames={seatDisplayNames}
              clickable={clickable} selected={interaction.selected} sleeveOf={sleeveOf} onClick={onClick} originOf={originOf} />
            {mode !== 'replay' && <RecentActions key={`actions:${state.gameId}`} session={session} seatDisplayNames={seatDisplayNames} />}
            {board.me && seatHand && (
              <Hand
                cards={seatHand.cards}
                faceDown={seatHand.faceDown}
                label={publicSpectator ? t('watch.handOf', { name: displayName(board.me.player.name) ?? '' }) : `${displayName(board.me.player.name) ?? 'Player'}'s hand`}
                clickable={EMPTY}
                selected={EMPTY}
                sleeve={sleeves.mine}
                onPlay={ignore}
                playLine={0}
                cardWidth={layout.handCard}
              />
            )}
            {board.me && !handHidden && mode === 'play' && (
              <Hand
                cards={handAndPlayables}
                fromZone={fromZone}
                revealed={revealedOwnIds}
                choosing={choosingInHand}
                clickable={pickerCards ? EMPTY : clickable}
                selected={interaction.selected}
                pending={pending}
                sleeve={sleeves.mine}
                onPlay={onClick}
                playLine={layout.playLine}
                cardWidth={layout.handCard}
                // wide: the fan keeps clear of your seat (it grows sideways with counters) and of the decision corner
                clearLeft={layout.tall || !plateRight ? 0 : plateRight + HAND_SEAT_GAP + (emotes ? EMOTE_BUTTON_ROOM : 0)}
                clearRight={layout.handClearRight}
              />
            )}

            {mode === 'play' ? (
              overlayOpen ? <div className={styles.viewPhases}>{phaseLadder}</div> : <ActionCluster
                interaction={cornerInteraction}
                phases={phaseLadder}
                preview={<CombatPreview view={view} mode={interaction.mode} preview={combatEstimate} />}
                payment={payment ? { ...payment, ...manaPayment, pool: board.me?.player.manaPool, onAutoPay: manaPayment.start } : undefined}
                awaiting={awaitingServer}
                status={state.status}
                canAct={canAct}
                special={!!view?.special}
                holdingPriority={holding}
                undoable={stack.length === 0 && (board.me?.player.statesSavedSize ?? 0) > 0}
                autoPassing={!!autoPassing}
                extra={prompt?.kind === 'ask' ? <AlwaysAnswerMenu gameId={state.gameId} prompt={prompt} onCommand={onCommand} /> : undefined}
                fullControl={fullControl}
                onFullControl={onFullControl}
                passTurn={passTurn}
                onPassTurn={onPassTurn}
                stalled={state.stalled}
                conceding={state.conceding ? { waitingOn: priorityName } : null}
                warning={blockWarned && blockWarned.prompt === interaction.prompt ? blockWarned.text : null}
                cards={askCards}
                onResend={onResend}
                onResync={onResync}
                onCommand={onCommand}
              />
            ) : (
              <>
                <div className={styles.viewPhases}>{phaseLadder}</div>
                {!publicSpectator && !state.browserInputLock && <SpectatorBar session={session} state={state} onLeave={leave} externalPerspective={mode === 'replay' && reviewLayout} />}
              </>
            )}

            {damageSplit && canAct && !awaitingServer && <DamageAssigner split={damageSplit} />}
            {canAct && <CombatPreviewMarks preview={combatEstimate} blocking={interaction.mode === 'declareBlockers'} />}
            {canAct && interaction.mode === 'declareAttackers' && !overlayOpen && (
              <AttackGroups groups={attackMany.groups} wanted={attackMany.wanted} busy={attackMany.busy} remaining={attackMany.remaining} onWant={attackMany.want} onStop={attackMany.stop} />
            )}
            {defenders && (attackDrop.manualDefender || !(automation.attackPlayerByDefault && defaultDefender(defenders))) && <DefenderPicker attacker={attackerName} options={defenders} onPick={onClick} />}
            <Vfx key={state.gameId} view={view} myPlayerId={myId} liveDraws={mode === 'play' && !state.resyncing && !state.gameOver} simpleOnly />
            <Arrows sourceId={arrowSource} targetIds={arrowTargets} live={choosingTargets} links={links} attacks={attacks} leads={leads} tints={arrowTint} stackTargets={stackTargets} />
            <EmoteBubbles view={view} gameId={state.gameId} />
            {mode === 'play' && <DecisionIdleNotice timing={view?.responseIdle} active={!state.gameOver && !awaitingServer} />}
            {mode === 'play' && <Coach view={view ?? null} mode={choosingStarter ? 'panel' : interaction.mode} awaiting={awaitingServer} gameOver={!!state.gameOver} />}
            {mode === 'play' && <LessonCoach gameId={state.gameId} view={view ?? null} mode={choosingStarter ? 'panel' : interaction.mode} awaiting={awaitingServer} gameOver={!!state.gameOver} />}
            {mode === 'watch' && publicSpectator ? <SpectatorCommentary /> : <GameLog key={`chat:${state.gameId}`} gameId={state.gameId} notices={state.notices} canChat={mode === 'play'} view={view} replayLog={replayLog} delayMs={state.broadcastDelayMs} seatDisplayNames={seatDisplayNames} />}
            {mode === 'watch' && !view && state.broadcastDelayMs > 0 && (
              <p className={styles.delayNote} role="status">
                The table appears in {delayLabel(Math.round(state.broadcastDelayMs / 1000))}: the broadcast delay holds the game back.
              </p>
            )}
            {mode === 'play' && <WatcherCount watchers={watchers} className={styles.watchers} />}
            <EngineBadge gameId={state.gameId} view={view} showNotice={mode === 'play' && !state.gameOver} />
            {!publicSpectator && !state.browserInputLock && <GameMenu
              gameId={state.gameId}
              quests={mode === 'play' && !state.gameOver}
              practice={mode === 'play' && !state.gameOver && !career && board.opponents.length > 0 && board.opponents.every((opponent) => opponent.player.isHuman === false)}
              solo={mode === 'play' && !state.gameOver && !career && !eventId && vsAi && (view?.turn ?? 0) > 0}
              careerAssists={mode === 'play' && !state.gameOver && career && !rustGame && !eventId && vsAi && (view?.turn ?? 0) > 0}
              vsAi={vsAi}
              onSaved={() => exit(false)}
              canConcede={canAct}
              onConcede={() => onCommand({ type: 'action', action: 'CONCEDE' })}
              onLeave={leave}
              rollback={canAct && !!view?.rollbackTurnsAllowed && (view?.turn ?? 0) > 0
                ? { ready: interaction.mode === 'priority' && !awaitingServer, canRequestPrevious: currentTurn > 1,
                    request: (turns) => onCommand({ type: 'action', action: 'ROLLBACK_TURNS', data: turns }) }
                : null}
            />}

            {interaction.mode === 'mulligan' && !awaitingServer && (
              <MulliganOverlay hand={hand} interaction={interaction} sleeve={sleeves.mine} onCommand={onCommand} />
            )}
            {choosingStarter && board.me && !awaitingServer && (
              <StartingPlayerOverlay
                me={{ id: board.me.player.playerId!, name: displayName(board.me.player.name) ?? 'You' }}
                opponents={board.opponents.map((opponent) => ({ id: opponent.player.playerId!, name: displayName(opponent.player.name) ?? 'Opponent' }))}
                onChoose={onClick}
              />
            )}
            {pickerCards && !awaitingServer && (
              <CardPicker
                title={landAnimation?.lands ? t('match.landAnimation.choose') : choosingFromHand ? 'Put cards on the bottom' : 'Choose cards'}
                animationNotices={landAnimation?.notices}
                cards={pickerCards}
                graveyards={graveyards}
                interaction={interaction}
                sleeve={sleeves.mine}
                footer={prompt ? <TriggerOrderOptions gameId={state.gameId} prompt={prompt} onCommand={onCommand} /> : undefined}
                onCommand={onCommand}
              />
            )}
            {interaction.mode === 'panel' && prompt && !awaitingServer && <ChoicePanel prompt={prompt} sourceId={choiceSource} dungeon={myDungeon} onCommand={onCommand} xLimit={announceLimit} startAtLimit={automation.xDefaultsToMax} />}
            {viewer && <ZoneViewer title={viewer.title} cards={viewerCards} exile={!!viewer.exile} onClose={() => openViewer(null)} />}
            {shownDungeon && shownDungeonPlayer && (
              <DungeonViewer
                title={shownDungeonPlayer.playerId === board.me?.player.playerId ? `Your dungeon: ${shownDungeon.name}` : `${shownDungeonPlayer.name}'s dungeon: ${shownDungeon.name}`}
                dungeon={shownDungeon}
                onClose={() => openDungeon(null)}
              />
            )}
            {state.gameOver && betweenGames && (
              <BetweenGames
                progress={betweenGames}
                won={state.endInfo?.won ? true : /\bdraw\b/i.test(state.endInfo?.gameInfo ?? '') ? null : false}
                onLeave={leave}
                leaveLabel={eventId ? 'Back to the event' : 'Leave match'}
                concedes={!eventId}
              />
            )}
            {state.gameOver && !betweenGames && (
              <GameOverOverlay
                message={state.gameOver}
                endInfo={state.endInfo}
                myName={board.me?.player.name ?? null}
                onLeave={leave}
                leaveLabel={eventId ? 'Back to the event' : career ? 'Back to Career' : vsPeople ? t('match.end.backToTables') : 'Back to Play'}
                // a rematch is only dealt against the computer; people go back to Tables
                onPlayAgain={mode === 'play' && deckId && !eventId && vsAi ? playAgain : undefined}
                onReview={mode === 'play' && vsAi && board.me ? () => setReviewing(true) : undefined}
                rewards={rewardsAfter ? <Suspense fallback={null}><RewardsBeat gameId={state.gameId} onDetails={() => exit(true)} /></Suspense> : undefined}
                stamps={stamps}
              />
            )}
            {reviewing && (
              <Dialog open onOpenChange={(open) => !open && setReviewing(false)} title="Game review" width="lg">
                <GameReview gameId={state.gameId} me={board.me?.player.name ?? null} onNavigate={() => setReviewing(false)} />
              </Dialog>
            )}
            <CardZoom large={spectating && largeZoom} big={bigZoom} />
            <CardDetail view={view} extra={pickerCards ?? viewerCards} sleeveOf={sleeveOf} attacking={attacking} blocking={blocking} />
          </div>
        );
      }}
    </Stage></ExilePresentationContext.Provider></CardStyleContext.Provider></TokenArtContext.Provider></LandStyleContext.Provider>
  );
  return state.browserInputLock ? <SpectatorFrame actions={
    <InputLockNotice lock={state.browserInputLock} onLeave={leave} leaveLabel={leaveLabel} onResync={onResync} />
  }>{stage}</SpectatorFrame> : stage;
}

interface RowProps {
  sleeve: string;
  animationNotices?: ReadonlyMap<string, LandNotice>;
  clickable: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  attacking: ReadonlySet<string>;
  blocking: ReadonlySet<string>;
  targeting: boolean;
  onClick(id: string): void;
  pending: string | null;
  onBlockDrop?(blockerId: string, attackerId: string): boolean;
  dropTargets?: ReadonlySet<string>;
}

/** "Smaller cards on the battlefield": rows cap their cards at this share of the usual size. */
const COMPACT_SCALE = 0.8;

/** One player's two rows of permanents. A crowded row shrinks its cards, then wraps, then overlaps them: never past its box. */
const Battlefield = memo(function Battlefield({ board, place, ...row }: RowProps & {
  board: PlayerBoard;
  place: RowsPlacement;
}) {
  const forward = board.isMe ? -1 : 1;
  const { left, width } = place;
  return (
    <>
      <Row groups={board.front} left={left} width={width} top={place.frontTop} ideal={place.frontIdeal} min={58} forward={forward} label="Creatures" flip={!board.isMe} {...row} />
      <Row groups={board.back} left={left} width={width} top={place.backTop} ideal={place.backIdeal} min={50} forward={forward} label="Lands & permanents" flip={!board.isMe} {...row} />
    </>
  );
});

function Row({ groups, left, width, top, ideal, min, forward, label, flip, ...rest }: RowProps & {
  groups: PermanentGroup[];
  left: number;
  width: number;
  top: number;
  ideal: number;
  min: number;
  forward: 1 | -1;
  /** printed into the zone outline */
  label: string;
  /** the opponent's zones read from their side: label at the top edge */
  flip: boolean;
}) {
  const compact = useSettings((settings) => settings.settings.compactBoard);
  const [placement, setPlacement] = useState({ groups, landTurned: false });
  if (placement.groups !== groups) {
    const previousLands = landTaps(placement.groups);
    const landTurned = [...landTaps(groups)].some(([id, tapped]) => previousLands.has(id) && previousLands.get(id) !== tapped);
    setPlacement({ groups, landTurned });
  }
  const height = ideal * (88 / 63);
  const fit = useMemo(
    () => fitRow(groups, width - 24, height, compact ? Math.round(ideal * COMPACT_SCALE) : ideal, compact ? Math.round(min * COMPACT_SCALE) : min),
    [groups, width, height, ideal, min, compact],
  );
  const overlap = fit.gap < 0;
  const breaks = new Set(fit.breaks);
  return (
    <div
      className={[styles.row, flip ? styles.rowFlip : '', overlap ? styles.rowOverlap : ''].join(' ')}
      style={{ left, top, width, height, columnGap: overlap ? 0 : fit.gap, ['--overlap' as string]: overlap ? `${fit.gap}px` : undefined }}
      data-label={label}
    >
      {groups.map((group, index) => (
        <Fragment key={group.key}>
          {breaks.has(index) && <i className={styles.lineBreak} style={{ height: fit.lineGap }} aria-hidden="true" />}
          <PermanentStack group={group} width={fit.cardWidth} forward={forward} settleImmediately={placement.landTurned} {...rest} />
        </Fragment>
      ))}
    </div>
  );
}

function landTaps(groups: PermanentGroup[]) {
  const taps = new Map<string, boolean>();
  for (const { members } of groups) {
    for (const card of members) {
      if (card.id && card.cardTypes?.includes('LAND')) taps.set(card.id, !!card.tapped);
    }
  }
  return taps;
}

/** An opponent's half: their rows mirrored above the seam, their seat, piles and hidden hand. */
function OpponentSide({ board, index, count, sleeve, handCount, replayHand, liveHand, revealed, deciding, layout, commanders, commanderDamage, outOfRange, look, displayName, modelInfo, accessory, ...row }: RowProps & {
  layout: MatchLayout;
  look: PlayerLook | undefined;
  displayName?: string;
  modelInfo?: AgentModel;
  accessory?: ReactNode;
  board: PlayerBoard;
  index: number;
  count: number;
  handCount: number;
  replayHand?: Readonly<Record<string, CardView>>;
  liveHand?: boolean;
  /** cards revealed from this hand and still in it */
  revealed: CardView[];
  deciding: boolean;
  commanders: readonly CommanderStatus[];
  commanderDamage: readonly { name: string; amount: number }[];
  outOfRange: boolean;
}) {
  const formatName = usePlayerNames();
  const place = layout.them(index, count);
  const player = board.player;
  return (
    <>
      <Battlefield board={board} sleeve={sleeve} place={place} {...row} />
      <div className={[styles.theirPlate, count > 1 ? styles.seat : '', look?.pet && count === 1 ? styles.withPet : ''].join(' ')} style={layout.theirPlate(index, count)}>
        <PlayerPlate bubbleSide="upper"
          player={player}
          displayName={displayName}
          modelInfo={modelInfo}
          isMe={false}
          sleeve={sleeve}
          targetable={row.clickable.has(player.playerId!)}
          selected={row.selected.has(player.playerId!)}
          deciding={deciding}
          onClick={() => row.onClick(player.playerId!)}
          commanderDamage={commanderDamage}
          outOfRange={outOfRange}
          look={look}
          handCount={handCount}
          accessory={accessory}
        />
        {look?.pet && count === 1 && (
          <div className={styles.theirPet}>
            <PetSpot pet={look.pet} owner={formatName(player.name ?? '', displayName)} isMe={false} />
          </div>
        )}
        {count > 1 && (
          <div className={styles.theirMini}>
            <MiniPiles player={player} commanders={commanders} />
          </div>
        )}
      </div>
      {count === 1 && (
        <div className={styles.theirPiles} style={layout.theirPiles}>
          <Piles player={player} sleeve={sleeve} isMe={false} commanders={commanders} />
        </div>
      )}
      {count > 1 && !layout.tall && <span className={styles.seatName} style={{ left: place.left + 16 }} aria-hidden="true"><PlayerLabel name={player.name ?? ''} displayName={displayName} /></span>}
      {replayHand ? (
        <RecordedHand live={liveHand} cards={replayHand} name={formatName(player.name ?? '', displayName)} sleeve={sleeve} left={layout.hiddenHandX(index, count)} />
      ) : <HiddenHand playerId={player.playerId!} count={handCount} revealed={revealed} sleeve={sleeve} left={layout.hiddenHandX(index, count)} />}
    </>
  );
}

function RecordedHand({ cards, name, sleeve, left, live }: { live?: boolean; cards: Readonly<Record<string, CardView>>; name: string; sleeve: string; left: number }) {
  const t = useT();
  const setZoom = useMatchUi((state) => state.setZoom);
  const openCard = (card: CardView, anchor: HTMLElement) => {
    const bounds = anchor.getBoundingClientRect();
    setZoom({ card, x: bounds.x + bounds.width / 2, y: bounds.bottom, sleeve, anchor });
  };
  return (
    <div className={styles.recordedHand} style={{ left }} role="group" aria-label={t(live ? 'watch.handOf' : 'replay.handOf', { name })}>
      {Object.entries(cards).map(([id, card]) => (
        <button key={id} type="button" aria-label={card.displayName ?? card.name ?? t(live ? 'watch.card' : 'replay.recordedCard')}
          onPointerEnter={(event) => openCard(card, event.currentTarget)} onPointerLeave={() => setZoom(null)}
          onFocus={(event) => openCard(card, event.currentTarget)} onBlur={() => setZoom(null)}
          onClick={(event) => openCard(card, event.currentTarget)}>
          <CardFace card={card} sleeve={sleeve} size="small" />
        </button>
      ))}
    </div>
  );
}

/** The backs of an opponent's hand peeking over the top edge; their spells fly out of it. */
function HiddenHand({ playerId, count, revealed, sleeve, left }: { playerId: string; count: number; revealed: CardView[]; sleeve: string; left: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useFlipOrigin(`hand:${playerId}`, ref);
  const t = useT();
  const setZoom = useMatchUi((state) => state.setZoom);
  const shown = Math.min(count, 10);
  // cards revealed from this hand show face up, marked, in place of as many backs
  const faceUp = revealed.slice(0, shown);
  const label = `${count} cards in hand` + (faceUp.length > 0 ? `, revealed: ${faceUp.map((card) => card.displayName ?? card.name).join(', ')}` : '');
  return (
    <div ref={ref} className={styles.hiddenHand} style={{ left }} aria-label={label} role="img">
      {Array.from({ length: shown }, (_, i) => {
        const card = faceUp[i];
        return card ? (
          <div
            key={card.cardId ?? card.id ?? i}
            className={[styles.hiddenCard, styles.revealedCard].join(' ')}
            style={{ ['--i' as string]: i - (shown - 1) / 2 }}
            onPointerEnter={(event) => setZoom({ card, x: event.clientX, y: event.clientY, sleeve, anchor: event.currentTarget })}
            onPointerLeave={() => setZoom(null)}
          >
            <CardFace card={card} sleeve={sleeve} size="small" />
            <span className={styles.revealedMark}>{t('match.hand.revealed')}</span>
          </div>
        ) : (
          <div key={i} className={styles.hiddenCard} style={{ ['--i' as string]: i - (shown - 1) / 2 }}>
            <CardFace card={{}} hidden sleeve={sleeve} size="small" />
          </div>
        );
      })}
      {count > 0 && (
        // A face-up card hangs over the stack's centre, so the count moves beside the fan instead of under it.
        <span
          className={styles.handCount}
          data-beside={faceUp.length > 0 || undefined}
          data-testid="hidden-hand-count"
          style={faceUp.length > 0 ? { ['--edge' as string]: `${((shown - 1) / 2) * 36 + 50}px` } : undefined}
        >
          {count}
        </span>
      )}
    </div>
  );
}

/** Asking to roll the game back is only possible while holding priority. */
interface RollbackOption {
  ready: boolean;
  canRequestPrevious: boolean;
  request(turns: 0 | 1): void;
}

const CONFIRM = {
  concede: {
    title: 'Concede this game?',
    description: 'Your opponent wins this game. You can\'t undo it.',
    action: 'Concede',
  },
  leave: {
    title: 'Leave this match?',
    description: 'You concede this game and the rest of the match. You can\'t undo it.',
    action: 'Leave match',
  },
  fork: {
    title: 'Try this turn again?',
    description: 'A new game starts from the start of this turn, with the same cards in the same places and the same draws to come. You leave this one.',
    action: 'Start the turn again',
  },
  save: {
    title: 'Save and leave?',
    description: 'The game is kept as it was at the start of this turn. Resume it from Home whenever you like.',
    action: 'Save and leave',
  },
  rollback: {
    title: 'Go back to the start of this turn?',
    description: 'Every other player must agree; a game against the computer goes back at once.',
    action: 'Ask to go back',
  },
  rollbackAi: {
    title: 'Take back this turn?',
    description: 'The game goes back to the start of this turn at once. Against the computer you can take back as often as you like.',
    action: 'Take it back',
  },
  rollbackPrevious: {
    title: 'Go back to the start of the previous turn?',
    description: 'The opponent must confirm before a human match is rewound.',
    action: 'Go back',
  },
  takeBack: {
    title: 'Take back this turn?',
    description: 'A new game starts from the start of this turn, with the same cards and the same draws to come. You get one take-back a Career game, and the game then pays half and counts for no quests.',
    action: 'Take it back',
  },
} as const;

function GameMenu({ gameId, quests, practice, solo, careerAssists, vsAi, onSaved, canConcede, onConcede, onLeave, rollback }: {
  gameId: string;
  /** playing (not watching or replaying) a game still running: the player's quests and what this game added */
  quests: boolean;
  /** a Career game against the computer, past the first turn: counted hints and one take-back, where the mode allows */
  careerAssists: boolean;
  /** every opponent is the computer */
  vsAi: boolean;
  /** a game against the computer only: the practice tools are on offer */
  practice: boolean;
  /** free play against the computer, past the first turn: advice, a fresh try at the turn, save and leave */
  solo: boolean;
  onSaved(): void;
  canConcede: boolean;
  onConcede(): void;
  onLeave(): void;
  rollback: RollbackOption | null;
}) {
  // conceding gives up this game; leaving a game in progress gives up the whole match
  const [confirming, setConfirming] = useState<keyof typeof CONFIRM | null>(null);
  const t = useT();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [practiceOpen, setPracticeOpen] = useState(false);
  const [adviceOpen, setAdviceOpen] = useState(false);
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(() => Boolean(document.fullscreenElement));
  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      // Keep previews, menus and dialogs portalled into the document visible.
      else await document.documentElement.requestFullscreen();
    } catch {
      notify(t('match.hud.fullscreen'), t('match.hud.fullscreenUnavailable'), 'error');
    }
  }
  const copy = confirming ? CONFIRM[confirming] : null;
  const assists = useSoloAssists(gameId, careerAssists).data;
  async function soloAction(choice: 'fork' | 'save' | 'takeBack') {
    try {
      if (choice === 'takeBack') {
        await tryTurnAgain(gameId, true);
        notify('Take back', 'A new game starts from the start of this turn.');
      } else if (choice === 'fork') {
        await tryTurnAgain(gameId);
        notify('Try again', 'A new game starts from the start of this turn.');
      } else {
        await saveAndLeave(gameId);
        notify('Saved', 'Resume the game from Home.');
        onSaved();
      }
    } catch (failure) {
      notify(choice === 'fork' ? 'Try again' : choice === 'takeBack' ? 'Take back' : 'Save', failure instanceof Error ? failure.message : String(failure));
    }
  }
  return (
    <div className={styles.menu}>
      <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenu.Trigger className={styles.menuButton} aria-label="Game menu">
          <Menu size={24} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className={styles.menuContent} align="end" sideOffset={8}>
            {quests && <QuestTracker gameId={gameId} open={menuOpen} />}
            <DropdownMenu.Item className={styles.menuItem} onSelect={() => setSettingsOpen(true)}>Settings</DropdownMenu.Item>
            {document.fullscreenEnabled && (
              <DropdownMenu.Item className={styles.menuItem} onSelect={() => void toggleFullscreen()}>
                {t(fullscreen ? 'match.hud.exitFullscreen' : 'match.hud.fullscreen')}
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item className={styles.menuItem} onSelect={() => setShortcutsOpen(true)}>{t('match.shortcuts.title')}</DropdownMenu.Item>
            {practice && (
              <DropdownMenu.Item className={styles.menuItem} onSelect={() => setPracticeOpen(true)}>Practice tools</DropdownMenu.Item>
            )}
            {practice && (
              <DropdownMenu.Item className={styles.menuItem} onSelect={() => setAdviceOpen(true)}>Ask the AI</DropdownMenu.Item>
            )}
            {careerAssists && assists?.hints && (
              <DropdownMenu.Item className={styles.menuItem} onSelect={() => setAdviceOpen(true)}>
                Ask for a hint ({assists.hintsLeft ?? 0} left)
              </DropdownMenu.Item>
            )}
            {careerAssists && assists?.takeBack && (
              <DropdownMenu.Item className={styles.menuItem} onSelect={() => setConfirming('takeBack')}>Take back this turn</DropdownMenu.Item>
            )}
            {solo && (
              <DropdownMenu.Item className={styles.menuItem} onSelect={() => setConfirming('fork')}>Try this turn again</DropdownMenu.Item>
            )}
            {solo && (
              <DropdownMenu.Item className={styles.menuItem} onSelect={() => setWhatIfOpen(true)}>Play an earlier turn…</DropdownMenu.Item>
            )}
            {solo && (
              <DropdownMenu.Item className={styles.menuItem} onSelect={() => setConfirming('save')}>Save and leave</DropdownMenu.Item>
            )}
            {rollback && (
              <DropdownMenu.Item
                className={styles.menuItem}
                disabled={!rollback.ready}
                title={rollback.ready ? undefined : 'Available while you have priority'}
                onSelect={() => setConfirming(vsAi ? 'rollbackAi' : 'rollback')}
              >
                {t('match.hud.rollbackCurrent')}
              </DropdownMenu.Item>
            )}
            {rollback?.canRequestPrevious && (
              <DropdownMenu.Item className={styles.menuItem} disabled={!rollback.ready} onSelect={() => setConfirming('rollbackPrevious')}>
                {t('match.hud.rollbackPrevious')}
              </DropdownMenu.Item>
            )}
            {canConcede && (
              <DropdownMenu.Item className={styles.menuItem} onSelect={() => setConfirming('concede')}>Concede</DropdownMenu.Item>
            )}
            <DropdownMenu.Item className={styles.menuItem} onSelect={() => (canConcede ? setConfirming('leave') : onLeave())}>
              Leave the game
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <KeyboardShortcuts open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      {practice && <PracticeTools gameId={gameId} open={practiceOpen} onOpenChange={setPracticeOpen} />}
      {practice && <AdviceDialog gameId={gameId} open={adviceOpen} onOpenChange={setAdviceOpen} />}
      {solo && <WhatIfDialog gameId={gameId} open={whatIfOpen} onOpenChange={setWhatIfOpen} />}
      {careerAssists && !practice && (
        <AdviceDialog
          gameId={gameId}
          open={adviceOpen}
          onOpenChange={setAdviceOpen}
          counted={{ hintsLeft: assists?.hintsLeft ?? 0 }}
          onUsed={() => refreshAssists(gameId)}
        />
      )}
      <Dialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={copy?.title ?? ''}
        description={copy?.description}
        width="sm"
        footer={(
          <>
            <Button variant="quiet" onClick={() => setConfirming(null)}>Keep playing</Button>
            <Button
              variant={confirming === 'concede' || confirming === 'leave' ? 'danger' : 'decision'}
              onClick={() => {
                const choice = confirming;
                setConfirming(null);
                if (choice === 'leave') onLeave();
                else if (choice === 'concede') onConcede();
                else if (choice === 'rollback' || choice === 'rollbackAi' || choice === 'rollbackPrevious') {
                  if (rollback?.ready) rollback.request(choice === 'rollbackPrevious' ? 1 : 0);
                }
                else if (choice === 'fork' || choice === 'save' || choice === 'takeBack') void soloAction(choice);
              }}
            >
              {copy?.action}
            </Button>
          </>
        )}
      >
        {null}
      </Dialog>
    </div>
  );
}
