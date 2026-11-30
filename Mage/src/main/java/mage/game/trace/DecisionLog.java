package mage.game.trace;

import mage.MageObject;
import mage.abilities.Ability;
import mage.abilities.Mode;
import mage.abilities.Modes;
import mage.cards.Card;
import mage.cards.CardWithSpellOption;
import mage.cards.SplitCard;
import mage.cards.DoubleFacedCard;
import mage.cards.PreparedSpellCopy;
import mage.constants.ManaType;
import mage.game.Game;
import mage.game.permanent.Permanent;
import mage.game.stack.StackObject;
import mage.players.Player;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.BiPredicate;

/**
 * Every answer the players gave, in order (Rust migration phase 0). With the decks and the seed it replays a game:
 * {@link mage.game.GameOptions#decisions} set to {@link #recording()} keeps the answers, set to {@link #replaying(List)} gives
 * them back instead of waiting for a client. A game replayed this way gives the recorded trace again.
 * <p>
 * Object ids change from game to game, so an answer names an object by where it is when the answer is given: a seat,
 * a zone and a position ({@code P1}, {@code H0.3}, {@code B5}, {@code S0}), an ability of one ({@code B5a2}) or a mode
 * of that ability ({@code H0.3a0m1}).
 *
 * @see mage.game.GameOptions#decisions
 */
public final class DecisionLog {

    public static final class Decision {
        public final int seat;
        /** an object reference, or null */
        public final String target;
        public final Boolean bool;
        public final Integer integer;
        public final String string;
        public final String manaType;
        /** a player reference, or null */
        public final String manaPlayer;
        /**
         * a player action that changes how the seat is asked ({@link mage.constants.PlayerAction} name, {@link #UNDO} or
         * {@link #ROLLBACK}), not an answer; null for an answer. Its data is in {@link #target} (an object) or
         * {@link #string}.
         */
        public final String action;

        public Decision(int seat, String target, Boolean bool, Integer integer, String string, String manaType, String manaPlayer) {
            this(seat, target, bool, integer, string, manaType, manaPlayer, null);
        }

        public Decision(int seat, String target, Boolean bool, Integer integer, String string, String manaType, String manaPlayer,
                        String action) {
            this.seat = seat;
            this.target = target;
            this.bool = bool;
            this.integer = integer;
            this.string = string;
            this.manaType = manaType;
            this.manaPlayer = manaPlayer;
            this.action = action;
        }

        /** a pass a player made without being asked ({@link #autoPass}) */
        boolean isPass() {
            return action == null && target == null && Boolean.FALSE.equals(bool) && integer == null && string == null
                    && manaType == null && manaPlayer == null;
        }

        /** the entry as JSON, without the absent fields */
        public com.google.gson.JsonObject toJson() {
            com.google.gson.JsonObject out = new com.google.gson.JsonObject();
            out.addProperty("seat", seat);
            if (action != null) out.addProperty("action", action);
            if (target != null) out.addProperty("target", target);
            if (bool != null) out.addProperty("bool", bool);
            if (integer != null) out.addProperty("int", integer);
            if (string != null) out.addProperty("string", string);
            if (manaType != null) out.addProperty("manaType", manaType);
            if (manaPlayer != null) out.addProperty("manaPlayer", manaPlayer);
            return out;
        }

        public static Decision fromJson(com.google.gson.JsonObject json) {
            if (json == null || !json.has("seat")) {
                throw new IllegalArgumentException("a decision needs its seat");
            }
            return new Decision(json.get("seat").getAsInt(), text(json, "target"),
                    json.has("bool") && !json.get("bool").isJsonNull() ? json.get("bool").getAsBoolean() : null,
                    json.has("int") && !json.get("int").isJsonNull() ? json.get("int").getAsInt() : null,
                    text(json, "string"), text(json, "manaType"), text(json, "manaPlayer"), text(json, "action"));
        }

        private static String text(com.google.gson.JsonObject json, String name) {
            return json.has(name) && !json.get(name).isJsonNull() ? json.get(name).getAsString() : null;
        }

        @Override
        public String toString() {
            StringBuilder out = new StringBuilder("seat ").append(seat);
            if (action != null) out.append(" action ").append(action);
            if (target != null) out.append(" target ").append(target);
            if (bool != null) out.append(" bool ").append(bool);
            if (integer != null) out.append(" int ").append(integer);
            if (string != null) out.append(" string ").append(string);
            if (manaType != null) out.append(" mana ").append(manaType).append(' ').append(manaPlayer);
            return out.toString();
        }
    }

    /** An answer given back, with the references turned into this game's ids. */
    public static final class Answer {
        public UUID target;
        public Boolean bool;
        public Integer integer;
        public String string;
        public ManaType manaType;
        public UUID manaPlayer;
    }

    /** undo of a player's last mana taps ({@code PlayerAction.UNDO}), as the server runs it on the game thread */
    public static final String UNDO = "UNDO";
    /** a turn rollback was committed: what came before it can't be played again (a game with one can't be forked after it) */
    public static final String ROLLBACK = "ROLLBACK";
    /**
     * a forked game went live here: the seat gets its new player's settings (the data, as JSON) and forgets the
     * recorded player's pass-until, trigger-order and automatic-answer choices
     */
    public static final String HAND_OFF = "HAND_OFF";

    /** Hears of every answer or action as it is kept (recording) or given back (replay), on the thread that made it. */
    public interface Listener {
        /**
         * @param index    the entry's place in the log, from 0
         * @param trace    the game's state when the answer was taken ({@link #trace(Game)}); null for an action
         * @param replayed whether the entry was given back from the log rather than made now
         */
        void entry(Game game, int index, Decision decision, String trace, boolean replayed);
    }

    /** Hears that a log which replayed a game's start has run out: from now on the players answer (see {@link #continuing}). */
    public interface LiveListener {
        /**
         * @param playerId the player being asked
         * @param prompted whether that player was already shown the question (it was asked, and its answer was due)
         */
        void live(Game game, UUID playerId, boolean prompted);
    }

    /** what {@link #consumeAutoPass} did */
    public enum AutoPass {
        /** pass now */
        PASS,
        /** the players answer from now on: don't pass, ask */
        LIVE,
        /** the log changed how the player is asked (an action): look again whether to pass */
        RECHECK,
        FAILED
    }

    private volatile boolean replay;
    /** replays a recorded start, then records what the players answer from there (a forked game) */
    private boolean continuing;
    private boolean autoPasses;
    /** name exile in the cards' order at the first answer (set it there), since Java's own order can't be repeated */
    private boolean autoStartOrder;
    private final List<Decision> decisions;
    /** for a continuing log: the trace each recorded answer was taken at (null entries aren't checked) */
    private List<String> expected;
    private int next = 0;
    /** set when a replay can't go on: what went wrong */
    private String failure;
    /** the entry at which a replay parted from the recorded game, or -1 */
    private int divergedAt = -1;
    private final List<Listener> listeners = new java.util.concurrent.CopyOnWriteArrayList<>();
    private final List<LiveListener> liveListeners = new java.util.concurrent.CopyOnWriteArrayList<>();
    /**
     * each card's place at the first priority (seat 0's library top first and hand, then seat 1's): exile is named in
     * this order, since Java's own (a hash map of exile zones) can't be reproduced
     */
    private Map<UUID, Integer> startOrder;

    private DecisionLog(boolean replay, List<Decision> decisions) {
        this.replay = replay;
        this.decisions = decisions;
    }

    public static DecisionLog recording() {
        return new DecisionLog(false, new ArrayList<>());
    }

    public static DecisionLog replaying(List<Decision> decisions) {
        return new DecisionLog(true, new ArrayList<>(decisions));
    }

    /**
     * A log a game can be forked from later ({@link #continuing}): it keeps the passes made without asking and names
     * exiled cards by their order at the first answer.
     */
    public static DecisionLog forkable() {
        DecisionLog log = recording();
        log.autoPasses = true;
        log.autoStartOrder = true;
        return log;
    }

    /** each card's place in the seats' libraries, hands and sideboards, seat 0 first */
    private void ensureStartOrder(Game game) {
        if (!autoStartOrder || startOrder != null) {
            return;
        }
        Map<UUID, Integer> order = new HashMap<>();
        for (UUID playerId : StateFingerprint.seats(game)) {
            Player player = game.getPlayer(playerId);
            if (player == null) {
                continue;
            }
            for (UUID id : player.getLibrary().getCardList()) {
                order.putIfAbsent(id, order.size());
            }
            for (UUID id : player.getHand()) {
                order.putIfAbsent(id, order.size());
            }
            for (UUID id : player.getSideboard()) {
                order.putIfAbsent(id, order.size());
            }
        }
        startOrder = order;
    }

    /**
     * A forked game: gives back {@code prefix} (which recorded its passes without asking, {@link #recordAutoPasses()}),
     * checking that each answer is taken at the recorded {@code traces}, then hands the game to its players and keeps
     * what they answer after it, in the same log. With no prefix the players answer from the start.
     *
     * @param traces the trace of each prefix entry ({@link #trace(Game)}), null for none or an unchecked entry
     */
    public static DecisionLog continuing(List<Decision> prefix, List<String> traces) {
        DecisionLog log = new DecisionLog(!prefix.isEmpty(), new ArrayList<>(prefix));
        log.continuing = !prefix.isEmpty();
        log.autoPasses = true;
        log.autoStartOrder = true;
        log.expected = traces == null ? null : new ArrayList<>(traces);
        if (log.expected != null && log.expected.size() != prefix.size()) {
            throw new IllegalArgumentException("one trace per entry");
        }
        return log;
    }

    public void addListener(Listener listener) {
        listeners.add(listener);
    }

    public void addLiveListener(LiveListener listener) {
        liveListeners.add(listener);
    }

    /** whether the passes a player makes without being asked are in the log ({@link #recordAutoPasses()}) */
    public synchronized boolean logsAutoPasses() {
        return autoPasses;
    }

    /** whether this log replays a recorded start before its players take over ({@link #continuing}), still or before */
    public synchronized boolean isContinuing() {
        return continuing;
    }

    /** the entries in the log: recorded, or to give back */
    public synchronized int size() {
        return decisions.size();
    }

    /** the entry at which the replay parted from the recorded game, or -1 */
    public synchronized int getDivergedAt() {
        return divergedAt;
    }

    /**
     * The game's state as an answer sees it, as a hash: the state fingerprint ({@link StateFingerprint}) and the
     * position of the game's random generator. Two runs that take an answer at the same trace are in step.
     */
    public static String trace(Game game) {
        mage.util.GameRandom random = game.getState().getRandom();
        String text = StateFingerprint.text(game) + "rng " + (random == null ? -1 : random.getState()) + '\n';
        return StateFingerprint.hashText(text);
    }

    private void fire(Game game, int index, Decision decision, String trace, boolean replayed) {
        for (Listener listener : listeners) {
            try {
                listener.entry(game, index, decision, trace, replayed);
            } catch (RuntimeException e) {
                org.apache.log4j.Logger.getLogger(DecisionLog.class).warn("Decision log listener failed: " + e);
            }
        }
    }

    private void fireLive(Game game, UUID playerId, boolean prompted) {
        for (LiveListener listener : liveListeners) {
            try {
                listener.live(game, playerId, prompted);
            } catch (RuntimeException e) {
                org.apache.log4j.Logger.getLogger(DecisionLog.class).warn("Decision log hand-off failed", e);
            }
        }
    }

    /**
     * The abilities the last ability picker offered ({@link Game#fireGetChoiceEvent}), by id. An ability a continuous
     * effect grants is added again with a new id each time the effects apply (Urborg's {T}: Add {B} on a Mutavault),
     * so by the time the answer is logged its id can be gone: it's named by its source and its place among the
     * source's abilities instead ({@link #ref}).
     */
    private Map<UUID, Ability> offered = new HashMap<>();

    public synchronized void offer(List<? extends Ability> abilities) {
        Map<UUID, Ability> now = new HashMap<>();
        for (Ability ability : abilities) {
            now.put(ability.getId(), ability);
        }
        offered = now;
    }

    public void setStartOrder(Map<UUID, Integer> startOrder) {
        this.startOrder = startOrder;
    }

    /** whether answers come from the log now (a replay, or a forked game's start) */
    public boolean isReplay() {
        return replay;
    }

    public synchronized List<Decision> getDecisions() {
        return Collections.unmodifiableList(new ArrayList<>(decisions));
    }

    /** answers given back so far (replay) */
    public synchronized int used() {
        return next;
    }

    public synchronized String getFailure() {
        return failure;
    }

    /**
     * From now on, log the passes a human player makes without being asked (its skip settings and pass-until actions)
     * too, so a copy of the game that asks at every priority stays in step (the Rust AI's, docs/rust/Ai.md).
     */
    public synchronized void recordAutoPasses() {
        autoPasses = true;
    }

    /** a pass the player made without being asked: logged as a pass when {@link #recordAutoPasses()} is on */
    public synchronized void autoPass(Game game, UUID playerId) {
        if (autoPasses) {
            record(game, playerId, null, false, null, null, null, null);
        }
    }

    /**
     * A replayed player passes without being asked, as the recorded one did: the log must have that pass next.
     *
     * @return PASS when it had (pass now), LIVE when the log ran out here (the players answer from now on: ask, don't
     * pass), FAILED when the log names something else ({@link #getFailure()})
     */
    public AutoPass consumeAutoPass(Game game, UUID playerId) {
        boolean live;
        synchronized (this) {
            if (failure != null) {
                return AutoPass.FAILED;
            }
            ensureStartOrder(game);
            int applied = applyActions(game);
            if (failure != null) {
                return AutoPass.FAILED;
            }
            if (applied > 0) {
                return AutoPass.RECHECK;
            }
            if (next >= decisions.size()) {
                if (!continuing) {
                    failure = "the log ends after " + decisions.size() + " answers";
                    return AutoPass.FAILED;
                }
                goLive();
                live = true;
            } else {
                live = false;
                Decision decision = decisions.get(next);
                int seat = seat(game, playerId);
                if (decision.seat != seat || !decision.isPass()) {
                    return diverge("answer " + next + " is " + decision + ", but seat " + seat + " passes without being asked");
                }
                String trace = checkTrace(game);
                if (failure != null) {
                    return AutoPass.FAILED;
                }
                fire(game, next, decision, trace, true);
                next++;
            }
        }
        if (live) {
            fireLive(game, playerId, false);
            return AutoPass.LIVE;
        }
        return AutoPass.PASS;
    }

    private AutoPass diverge(String why) {
        failure = why;
        divergedAt = next;
        return AutoPass.FAILED;
    }

    /** the trace now, checked against the recorded one for the next entry (sets the failure when they differ) */
    private String checkTrace(Game game) {
        boolean check = expected != null && next < expected.size() && expected.get(next) != null;
        String trace = check || !listeners.isEmpty() ? trace(game) : null;
        if (check && !expected.get(next).equals(trace)) {
            diverge("the game parted from the recorded one at answer " + next);
        }
        return trace;
    }

    /** the replay has given back its whole start: the players answer from now on, into this log */
    private void goLive() {
        replay = false;
        continuing = false;
        expected = null;
    }

    /** the actions at the head of the log, done now (replay); how many */
    private int applyActions(Game game) {
        int applied = 0;
        while (failure == null && next < decisions.size() && decisions.get(next).action != null) {
            Decision decision = decisions.get(next);
            if (ROLLBACK.equals(decision.action)) {
                diverge("answer " + next + " is a turn rollback, which can't be played again");
                return applied;
            }
            UUID playerId = decision.seat >= 0 && decision.seat < StateFingerprint.seats(game).size()
                    ? StateFingerprint.seats(game).get(decision.seat) : null;
            if (playerId == null) {
                diverge("action " + next + " names seat " + decision.seat + ", which isn't in this game");
                return applied;
            }
            applyAction(game, playerId, decision);
            fire(game, next, decision, null, true);
            next++;
            applied++;
        }
        return applied;
    }

    /**
     * A player's action, as the server first did it: one that changes how that player is asked from then on (pass
     * until, mana payment, trigger order, automatic answers, undo).
     */
    public static void applyAction(Game game, UUID playerId, Decision decision) {
        Player player = game.getPlayer(playerId);
        if (player == null) {
            return;
        }
        switch (decision.action) {
            case HAND_OFF:
                if (decision.string != null) {
                    mage.players.net.UserData data = mage.players.net.UserData.getDefaultUserDataView();
                    data.update(new com.google.gson.Gson().fromJson(decision.string, mage.players.net.UserData.class));
                    player.setUserData(data);
                }
                for (mage.constants.PlayerAction reset : new mage.constants.PlayerAction[]{
                        mage.constants.PlayerAction.PASS_PRIORITY_CANCEL_ALL_ACTIONS,
                        mage.constants.PlayerAction.TRIGGER_AUTO_ORDER_RESET_ALL,
                        mage.constants.PlayerAction.REQUEST_AUTO_ANSWER_RESET_ALL,
                        mage.constants.PlayerAction.RESET_AUTO_SELECT_REPLACEMENT_EFFECTS,
                        mage.constants.PlayerAction.UNHOLD_PRIORITY}) {
                    game.sendPlayerAction(reset, playerId, null);
                }
                return;
            case UNDO:
                synchronized (game) {
                    if (!player.isInPayManaMode() && game.getStack().isEmpty() && player.getStoredBookmark() != -1) {
                        player.restoreState(player.getStoredBookmark(), "undo", game);
                        player.setStoredBookmark(-1);
                        game.fireUpdatePlayersEvent();
                    }
                }
                return;
            case "MANA_AUTO_PAYMENT_ON":
            case "MANA_AUTO_PAYMENT_OFF":
                game.setManaPaymentMode(playerId, decision.action.endsWith("_ON"));
                return;
            case "MANA_AUTO_PAYMENT_RESTRICTED_ON":
            case "MANA_AUTO_PAYMENT_RESTRICTED_OFF":
                game.setManaPaymentModeRestricted(playerId, decision.action.endsWith("_ON"));
                return;
            case "USE_FIRST_MANA_ABILITY_ON":
            case "USE_FIRST_MANA_ABILITY_OFF":
                game.setUseFirstManaAbility(playerId, decision.action.endsWith("_ON"));
                return;
            default:
                Object data = decision.target != null ? resolve(game, decision.target) : decision.string;
                game.sendPlayerAction(mage.constants.PlayerAction.valueOf(decision.action), playerId, data);
        }
    }

    /** the player actions a replay has to do again, as {@link #recordAction} keeps them */
    public static boolean replayable(mage.constants.PlayerAction action) {
        switch (action) {
            case PASS_PRIORITY_UNTIL_MY_NEXT_TURN:
            case PASS_PRIORITY_UNTIL_TURN_END_STEP:
            case PASS_PRIORITY_UNTIL_NEXT_TURN:
            case PASS_PRIORITY_UNTIL_NEXT_TURN_SKIP_STACK:
            case PASS_PRIORITY_UNTIL_NEXT_MAIN_PHASE:
            case PASS_PRIORITY_UNTIL_STACK_RESOLVED:
            case PASS_PRIORITY_UNTIL_END_STEP_BEFORE_MY_NEXT_TURN:
            case PASS_PRIORITY_CANCEL_ALL_ACTIONS:
            case MANA_AUTO_PAYMENT_ON:
            case MANA_AUTO_PAYMENT_OFF:
            case MANA_AUTO_PAYMENT_RESTRICTED_ON:
            case MANA_AUTO_PAYMENT_RESTRICTED_OFF:
            case USE_FIRST_MANA_ABILITY_ON:
            case USE_FIRST_MANA_ABILITY_OFF:
            case TRIGGER_AUTO_ORDER_ABILITY_FIRST:
            case TRIGGER_AUTO_ORDER_ABILITY_LAST:
            case TRIGGER_AUTO_ORDER_NAME_FIRST:
            case TRIGGER_AUTO_ORDER_NAME_LAST:
            case TRIGGER_AUTO_ORDER_RESET_ALL:
            case REQUEST_AUTO_ANSWER_ID_NO:
            case REQUEST_AUTO_ANSWER_ID_YES:
            case REQUEST_AUTO_ANSWER_TEXT_NO:
            case REQUEST_AUTO_ANSWER_TEXT_YES:
            case REQUEST_AUTO_ANSWER_RESET_ALL:
            case RESET_AUTO_SELECT_REPLACEMENT_EFFECTS:
            case HOLD_PRIORITY:
            case UNHOLD_PRIORITY:
                return true;
            default:
                return false;
        }
    }

    /**
     * Keeps a player action ({@link #replayable}, {@link #UNDO} or {@link #ROLLBACK}) in its place among the answers;
     * nothing while replaying, or in a log that isn't {@link #forkable()} or {@link #continuing}. Data that names an object is kept as its reference.
     */
    public synchronized Decision recordAction(Game game, UUID playerId, String action, Object data) {
        // only a log a game can be forked from keeps actions (the Rust AI's reads answers only)
        if (replay || !autoStartOrder) {
            return null;
        }
        ensureStartOrder(game);
        String target = data instanceof UUID ? ref(game, (UUID) data) : null;
        String string = data != null && !(data instanceof UUID) ? data.toString() : null;
        Decision decision = new Decision(playerId == null ? -1 : seat(game, playerId), target, null, null, string, null, null, action);
        decisions.add(decision);
        fire(game, decisions.size() - 1, decision, null, false);
        return decision;
    }

    public synchronized void record(Game game, UUID playerId, UUID target, Boolean bool, Integer integer, String string,
                                    ManaType manaType, UUID manaPlayer) {
        if (replay) {
            return;
        }
        ensureStartOrder(game);
        String targetRef = ref(game, target);
        if (targetRef != null && targetRef.startsWith("?") && offered.containsKey(target)) {
            String granted = grantedRef(game, offered.get(target));
            if (granted != null) {
                targetRef = granted;
            }
        }
        Decision decision = new Decision(seat(game, playerId), targetRef, bool, integer, string,
                manaType == null ? null : manaType.name(), ref(game, manaPlayer));
        decisions.add(decision);
        if (!listeners.isEmpty()) {
            fire(game, decisions.size() - 1, decision, trace(game), false);
        }
    }

    /**
     * The next answer, for this player. Null when the log is used up or names another player or an object that isn't
     * there: the replay has gone off the recorded game ({@link #getFailure()}).
     */
    public Answer next(Game game, UUID playerId) {
        Answer answer;
        synchronized (this) {
            answer = nextLocked(game, playerId);
            if (answer != null || failure != null || replay) {
                return answer;
            }
        }
        // a continuing log ran out: the player answers this question itself
        fireLive(game, playerId, true);
        return null;
    }

    private Answer nextLocked(Game game, UUID playerId) {
        if (failure != null) {
            return null;
        }
        ensureStartOrder(game);
        applyActions(game);
        if (failure != null) {
            return null;
        }
        if (next >= decisions.size()) {
            if (continuing) {
                goLive();
                return null;
            }
            failure = "the log ends after " + decisions.size() + " answers";
            return null;
        }
        Decision decision = decisions.get(next);
        int seat = seat(game, playerId);
        if (decision.seat != seat) {
            diverge("answer " + next + " is seat " + decision.seat + "'s, but seat " + seat + " is asked");
            return null;
        }
        String trace = checkTrace(game);
        if (failure != null) {
            return null;
        }
        Answer answer = new Answer();
        answer.target = resolve(game, decision.target);
        answer.manaPlayer = resolve(game, decision.manaPlayer);
        if ((decision.target != null && answer.target == null) || (decision.manaPlayer != null && answer.manaPlayer == null)) {
            diverge("answer " + next + " names " + decision + ", which isn't in this game");
            return null;
        }
        answer.bool = decision.bool;
        answer.integer = decision.integer;
        answer.string = decision.string;
        answer.manaType = decision.manaType == null ? null : ManaType.valueOf(decision.manaType);
        fire(game, next, decision, trace, true);
        next++;
        return answer;
    }

    private static int seat(Game game, UUID playerId) {
        return StateFingerprint.seats(game).indexOf(playerId);
    }

    /** where the object is now, or {@code ?<id>} when it can't be placed */
    public static String ref(Game game, UUID id) {
        if (id == null) {
            return null;
        }
        // CHOOSE_MODE's Done and Cancel
        if (id.equals(Modes.CHOOSE_OPTION_DONE_ID)) {
            return "MD";
        }
        if (id.equals(Modes.CHOOSE_OPTION_CANCEL_ID)) {
            return "MC";
        }
        String[] found = {null};
        visit(game, (ref, objectId) -> {
            if (id.equals(objectId)) {
                found[0] = ref;
                return true;
            }
            return false;
        });
        if (found[0] == null && System.getenv("PLAYMAT_AI_DEBUG") != null) {
            MageObject o = game.getObject(id);
            StringBuilder where = new StringBuilder();
            for (Permanent p : game.getState().getBattlefield().getAllPermanents()) {
                for (Ability a : p.getAbilities()) {
                    if (a.getId().equals(id)) where.append(" ability of ").append(p.getName()).append(" ").append(a.getRule());
                }
            }
            org.apache.log4j.Logger.getLogger(DecisionLog.class).info("unplaced id " + id + ": "
                    + (o == null ? "no object" : o.getClass().getSimpleName() + " " + o.getName()) + where);
        }
        return found[0] != null ? found[0] : "?" + id;
    }

    /**
     * An offered ability whose id is gone: its source's reference and the place of the source's ability that is the
     * same now (same class and rule), as {@link #object} numbers them; null when there's none.
     */
    private static String grantedRef(Game game, Ability ability) {
        String source = ref(game, ability.getSourceId());
        MageObject object = game.getObject(ability.getSourceId());
        if (source == null || source.startsWith("?") || object == null) {
            return null;
        }
        Iterable<? extends Ability> abilities = object instanceof Card ? ((Card) object).getAbilities(game) : object.getAbilities();
        int j = 0;
        for (Ability a : abilities) {
            if (a.getClass().equals(ability.getClass()) && a.getRule().equals(ability.getRule())) {
                return source + "a" + j;
            }
            j++;
        }
        return null;
    }

    public static UUID resolve(Game game, String ref) {
        if (ref == null) {
            return null;
        }
        if (ref.equals("MD")) {
            return Modes.CHOOSE_OPTION_DONE_ID;
        }
        if (ref.equals("MC")) {
            return Modes.CHOOSE_OPTION_CANCEL_ID;
        }
        UUID[] found = {null};
        visit(game, (candidate, objectId) -> {
            if (ref.equals(candidate)) {
                found[0] = objectId;
                return true;
            }
            return false;
        });
        return found[0];
    }

    /** every object an answer can name and its reference (the first, for an object with two), to map a view's ids */
    public static Map<UUID, String> refs(Game game) {
        Map<UUID, String> out = new HashMap<>();
        visit(game, (ref, objectId) -> {
            out.putIfAbsent(objectId, ref);
            return false;
        });
        return out;
    }

    /**
     * Every object an answer can name, with its reference, in a fixed order; stops when {@code visitor} says so.
     */
    private static boolean visit(Game game, BiPredicate<String, UUID> visitor) {
        List<UUID> seats = StateFingerprint.seats(game);
        for (int s = 0; s < seats.size(); s++) {
            if (visitor.test("P" + s, seats.get(s))) {
                return true;
            }
        }
        for (int s = 0; s < seats.size(); s++) {
            Player player = game.getPlayer(seats.get(s));
            if (player == null) {
                continue;
            }
            if (cards(game, "H" + s + ".", player.getHand(), visitor)
                    || cards(game, "L" + s + ".", player.getLibrary().getCardList(), visitor)
                    || cards(game, "G" + s + ".", player.getGraveyard(), visitor)) {
                return true;
            }
        }
        int i = 0;
        for (Permanent permanent : game.getState().getBattlefield().getAllPermanents()) {
            if (object(game, "B" + i++, permanent, visitor)) {
                return true;
            }
        }
        i = 0;
        for (StackObject object : game.getState().getStack()) {
            if (object(game, "S" + i++, object, visitor)) {
                return true;
            }
        }
        i = 0;
        List<Card> exiled = new ArrayList<>(game.getState().getExile().getAllCards(game));
        DecisionLog log = game.getOptions() == null ? null : game.getOptions().decisions;
        if (log != null && log.startOrder != null) {
            Map<UUID, Integer> order = log.startOrder;
            // a prepared copy isn't a start card: it goes after them, in its permanent's start order (the exile zones
            // are a HashMap, so two copies would otherwise come in any order)
            exiled.sort(Comparator.comparingInt(c -> {
                Integer at = order.get(c.getId());
                if (at != null) {
                    return at;
                }
                if (c instanceof PreparedSpellCopy) {
                    Integer of = order.get(((PreparedSpellCopy) c).getPreparedPermanentId());
                    if (of != null) {
                        return order.size() + of;
                    }
                }
                return Integer.MAX_VALUE;
            }));
        }
        for (Card card : exiled) {
            if (object(game, "E" + i++, card, visitor)) {
                return true;
            }
        }
        i = 0;
        for (MageObject object : game.getState().getCommand()) {
            if (object(game, "M" + i++, object, visitor)) {
                return true;
            }
        }
        i = 0;
        for (Ability ability : game.getState().getSpecialActions()) {
            if (ability(ability, "X" + i++, visitor)) {
                return true;
            }
        }
        for (int s = 0; s < seats.size(); s++) {
            i = 0;
            for (Ability ability : game.getState().getTriggered(seats.get(s))) {
                if (ability(ability, "T" + s + "." + i++, visitor)) {
                    return true;
                }
            }
        }
        // cards outside the game (Learn's Lessons): each player's sideboard, in its order
        for (int s = 0; s < seats.size(); s++) {
            Player player = game.getPlayer(seats.get(s));
            if (player != null && cards(game, "O" + s + ".", player.getSideboard(), visitor)) {
                return true;
            }
        }
        return false;
    }

    private static boolean cards(Game game, String prefix, Iterable<UUID> ids, BiPredicate<String, UUID> visitor) {
        int i = 0;
        for (UUID id : ids) {
            if (object(game, prefix + i++, game.getCard(id), visitor)) {
                return true;
            }
        }
        return false;
    }

    private static boolean cards(Game game, String prefix, List<Card> cards, BiPredicate<String, UUID> visitor) {
        int i = 0;
        for (Card card : cards) {
            if (object(game, prefix + i++, card, visitor)) {
                return true;
            }
        }
        return false;
    }

    /** the object, then each of its abilities and their modes */
    private static boolean object(Game game, String ref, MageObject object, BiPredicate<String, UUID> visitor) {
        if (object == null) {
            return false;
        }
        if (visitor.test(ref, object.getId())) {
            return true;
        }
        if (object instanceof StackObject && ((StackObject) object).getStackAbility() != null
                && ability(((StackObject) object).getStackAbility(), ref + "s", visitor)) {
            return true;
        }
        Iterable<? extends Ability> abilities = object instanceof Card ? ((Card) object).getAbilities(game) : object.getAbilities();
        int j = 0;
        for (Ability ability : abilities) {
            if (ability(ability, ref + "a" + j++, visitor)) {
                return true;
            }
        }
        // a permanent that is one face of a card (a Pathway): the client can click the whole card
        if (object instanceof Permanent) {
            Card main = ((Permanent) object).getMainCard();
            if (main != null && !main.getId().equals(object.getId()) && visitor.test(ref + "f0", main.getId())) {
                return true;
            }
        }
        // a double-faced card's faces, or the spell of a card with one (an adventure, an omen), which a client can click instead of the card
        if (object instanceof DoubleFacedCard) {
            DoubleFacedCard card = (DoubleFacedCard) object;
            return visitor.test(ref + "f0", card.getLeftHalfCard().getId())
                    || visitor.test(ref + "f1", card.getRightHalfCard().getId());
        }
        if (object instanceof CardWithSpellOption) {
            return visitor.test(ref + "f1", ((CardWithSpellOption) object).getSpellCard().getId());
        }
        // a split card's (a Room's) halves, each the half and its spell, which a cast chooses between
        if (object instanceof SplitCard) {
            SplitCard card = (SplitCard) object;
            Card[] halves = {card.getLeftHalfCard(), card.getRightHalfCard()};
            for (int h = 0; h < 2; h++) {
                if (halves[h] != null && (visitor.test(ref + "h" + h, halves[h].getId())
                        || visitor.test(ref + "h" + h, halves[h].getSpellAbility().getId()))) {
                    return true;
                }
            }
        }
        return false;
    }

    private static boolean ability(Ability ability, String ref, BiPredicate<String, UUID> visitor) {
        if (visitor.test(ref, ability.getId())) {
            return true;
        }
        int k = 0;
        for (Mode mode : ability.getModes().values()) {
            if (visitor.test(ref + "m" + k++, mode.getId())) {
                return true;
            }
        }
        return false;
    }
}
