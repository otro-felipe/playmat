package org.mage.test.serverside.trace;

import mage.cards.decks.DeckCardLists;
import mage.cards.repository.CardScanner;
import mage.constants.MultiplayerAttackOption;
import mage.constants.PhaseStep;
import mage.constants.PlayerAction;
import mage.constants.RangeOfInfluence;
import mage.game.Game;
import mage.game.GameOptions;
import mage.game.TwoPlayerDuel;
import mage.game.TwoPlayerMatch;
import mage.game.events.PlayerQueryEvent;
import mage.game.match.Match;
import mage.game.match.MatchOptions;
import mage.game.mulligan.MulliganType;
import mage.game.trace.DecisionLog;
import mage.game.trace.StateFingerprint;
import mage.player.human.HumanPlayer;
import mage.players.Player;
import mage.players.net.UserData;
import mage.util.RandomUtil;
import mage.util.ThreadUtils;
import org.junit.Assert;
import org.junit.Before;
import org.junit.Test;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Admin analysis forks (docs/admin-analysis/SPEC.md 1): a game is (basis, inputs). Two human seats play a seeded game
 * (spells with targets, a mulligan, a pass-until action and the passes it makes without asking); a new game from the
 * same decks, seed and seating replays the inputs before a mid-turn cursor, takes each at its recorded trace, and goes
 * live at that cursor in the same state (random generator, hands and libraries included), asking the same seat. The
 * same mechanism forks a fork and resumes a paused game; a replay that parts from its source says where.
 */
public class ForkReplayTest {

    private static final long GAME_TIMEOUT_MS = 5 * 60 * 1000L;
    private static final long SEED = 7L;
    private static final int TURNS = 12;

    @Before
    public void setUp() {
        CardScanner.scan();
    }

    /** one input as a game's log gave it out */
    static final class Entry {
        final int index;
        final DecisionLog.Decision decision;
        final String trace;
        final boolean replayed;
        final int turn;
        final String step;
        final String text;

        Entry(int index, DecisionLog.Decision decision, String trace, boolean replayed, int turn, String step, String text) {
            this.index = index;
            this.decision = decision;
            this.trace = trace;
            this.replayed = replayed;
            this.turn = turn;
            this.step = step;
            this.text = text;
        }
    }

    /** a played game: its inputs, where it went live, where it paused */
    static final class Run {
        final List<Entry> entries = Collections.synchronizedList(new ArrayList<>());
        DecisionLog log;
        volatile String liveTrace;
        volatile String liveText;
        volatile int liveSeat = -1;
        volatile boolean livePrompted;
        volatile int lives;
        volatile String pausedTrace;
        volatile int pausedAt = -1;
        volatile int mulligans;
        volatile int passUntils;

        List<DecisionLog.Decision> decisions(int count) {
            List<DecisionLog.Decision> out = new ArrayList<>();
            for (int i = 0; i < count; i++) out.add(entries.get(i).decision);
            return out;
        }

        List<String> traces(int count) {
            List<String> out = new ArrayList<>();
            for (int i = 0; i < count; i++) out.add(entries.get(i).trace);
            return out;
        }
    }

    @Test
    public void forkReplaysToTheCursorThenGoesLiveForksOfForksAndPausesResumeAndDivergenceIsCaught() throws Exception {
        // the source game, recorded as every forkable game is
        Run source = play(DecisionLog.forkable(), 11, -1);
        int n = source.entries.size();
        Assert.assertTrue("the source game had inputs: " + n, n > 60);
        Assert.assertTrue("a mulligan was taken", source.mulligans > 0);
        Assert.assertTrue("a pass-until action was kept among the inputs", source.passUntils > 0
                && source.entries.stream().anyMatch(e -> e.decision.action != null));
        Assert.assertTrue("passes made without asking were kept",
                source.entries.stream().filter(e -> e.decision.action == null && e.decision.target == null
                        && Boolean.FALSE.equals(e.decision.bool)).count() > 5);
        Assert.assertTrue("a targeted spell was answered", source.entries.stream().anyMatch(e -> e.decision.target != null
                && e.decision.target.startsWith("P")));
        for (Entry entry : source.entries) {
            Assert.assertFalse("inputs are live in the source", entry.replayed);
            Assert.assertEquals("an input survives its JSON", entry.decision.toString(),
                    DecisionLog.Decision.fromJson(entry.decision.toJson()).toString());
        }

        // (a) a fork at a mid-turn cursor
        int cursor = cursor(source, n / 2);
        Entry at = source.entries.get(cursor);
        Run fork = play(DecisionLog.continuing(source.decisions(cursor), source.traces(cursor)), 23, -1);
        Assert.assertNull("the re-run never parted: " + fork.log.getFailure(), fork.log.getFailure());
        Assert.assertEquals("the fork went live once", 1, fork.lives);
        Assert.assertEquals("live in the recorded state (hands, libraries, board)", at.text, fork.liveText);
        Assert.assertEquals("live at the recorded trace (random generator included)", at.trace, fork.liveTrace);
        Assert.assertEquals("the seat the source asked is asked", at.decision.seat, fork.liveSeat);
        for (int i = 0; i < cursor; i++) {
            Entry replayed = fork.entries.get(i);
            Assert.assertTrue(replayed.replayed);
            Assert.assertEquals("input " + i + " is taken at its recorded trace", source.entries.get(i).trace, replayed.trace);
        }
        Assert.assertTrue("the fork played on live: " + fork.entries.size(), fork.entries.size() > cursor + 20);
        Assert.assertFalse(fork.entries.get(cursor).replayed);

        // (b) a fork of the fork, inside the fork's own play
        int cursor2 = cursor(fork, cursor + 10);
        Entry at2 = fork.entries.get(cursor2);
        Run fork2 = play(DecisionLog.continuing(fork.decisions(cursor2), fork.traces(cursor2)), 31, -1);
        Assert.assertNull(fork2.log.getFailure(), fork2.log.getFailure());
        Assert.assertEquals(at2.text, fork2.liveText);
        Assert.assertEquals(at2.trace, fork2.liveTrace);
        Assert.assertEquals(at2.decision.seat, fork2.liveSeat);

        // (c) pause a fork while it waits for an answer, then resume it: every input of the paused segment again
        Run paused = play(DecisionLog.continuing(source.decisions(cursor), source.traces(cursor)), 23, cursor + 25);
        Assert.assertTrue("the fork paused", paused.pausedAt > cursor);
        Run resumed = play(DecisionLog.continuing(paused.decisions(paused.pausedAt), paused.traces(paused.pausedAt)), 41, -1);
        Assert.assertNull(resumed.log.getFailure(), resumed.log.getFailure());
        Assert.assertEquals("the resumed game is where the paused one waited", paused.pausedTrace, resumed.liveTrace);
        Assert.assertTrue("and it is asked again", resumed.livePrompted);

        // (d) a re-run that parts from the recorded game says at which input
        List<String> wrong = source.traces(cursor);
        int bad = answerAtOrAfter(source, cursor / 2);
        wrong.set(bad, "0000000000000000");
        Run diverged = play(DecisionLog.continuing(source.decisions(cursor), wrong), 23, -1);
        Assert.assertEquals("diverged at the changed input", bad, diverged.log.getDivergedAt());
        Assert.assertNotNull(diverged.log.getFailure());
        Assert.assertEquals("a diverged fork never goes live", 0, diverged.lives);

        // (e) a turn rollback can't be replayed
        List<DecisionLog.Decision> withRollback = source.decisions(cursor);
        List<String> rollbackTraces = source.traces(cursor);
        int rolled = answerAtOrAfter(source, cursor / 3);
        withRollback.add(rolled, new DecisionLog.Decision(-1, null, null, null, null, null, null, DecisionLog.ROLLBACK));
        rollbackTraces.add(rolled, null);
        Run rollback = play(DecisionLog.continuing(withRollback, rollbackTraces), 23, -1);
        Assert.assertEquals(rolled, rollback.log.getDivergedAt());
        Assert.assertTrue(rollback.log.getFailure(), rollback.log.getFailure().contains("rollback"));
    }

    /** the first answer (not an action) at or after {@code from} in a step a turn is in the middle of */
    private static int cursor(Run run, int from) {
        for (int i = from; i < run.entries.size(); i++) {
            Entry entry = run.entries.get(i);
            if (entry.decision.action == null && entry.turn >= 2 && ("PRECOMBAT_MAIN".equals(entry.step)
                    || "DECLARE_ATTACKERS".equals(entry.step) || "DECLARE_BLOCKERS".equals(entry.step)
                    || "POSTCOMBAT_MAIN".equals(entry.step))) {
                return i;
            }
        }
        Assert.fail("no mid-turn answer after " + from);
        return -1;
    }

    private static int answerAtOrAfter(Run run, int from) {
        for (int i = from; i < run.entries.size(); i++) {
            if (run.entries.get(i).decision.action == null) return i;
        }
        Assert.fail("no answer after " + from);
        return -1;
    }

    /**
     * Plays a game with this log: a seeded driver answers whenever the log doesn't (from the start when it records,
     * from the hand-off when it continues). With {@code pauseAt}, the game ends (as a fork's pause takes its table
     * down) at the first question asked once the log has that many entries.
     */
    private Run play(DecisionLog log, long driverSeed, int pauseAt) throws Exception {
        Run run = new Run();
        run.log = log;
        Game game = new TwoPlayerDuel(MultiplayerAttackOption.LEFT, RangeOfInfluence.ALL,
                MulliganType.GAME_DEFAULT.getMulligan(0), 60, 20, 7);
        Match match = new TwoPlayerMatch(new MatchOptions("fork test", "Two Player Duel", false));
        HumanPlayer one = new HumanPlayer("One", RangeOfInfluence.ALL, 1);
        HumanPlayer two = new HumanPlayer("Two", RangeOfInfluence.ALL, 1);
        one.setUserData(UserData.getDefaultUserDataView());
        two.setUserData(UserData.getDefaultUserDataView());
        GameTraceTest.seat(game, match, one, deck("Grizzly Bears", "Giant Growth", "Forest"));
        GameTraceTest.seat(game, match, two, deck("Hill Giant", "Shock", "Mountain"));
        GameOptions options = new GameOptions();
        options.testMode = false;
        options.rollbackTurnsAllowed = false;
        options.stopOnTurn = TURNS;
        options.stopAtStep = PhaseStep.UNTAP;
        options.seed = SEED;
        options.quietSeed = true;
        options.decisions = log;
        game.setGameOptions(options);

        log.addListener((g, index, decision, trace, replayed) -> run.entries.add(new Entry(index, decision, trace, replayed,
                g.getTurnNum(), g.getTurnStepType() == null ? "-" : g.getTurnStepType().name(), StateFingerprint.text(g))));
        ExecutorService answers = Executors.newSingleThreadExecutor();
        RandomDriver driver = new RandomDriver(game, answers, new Random(driverSeed));
        Random extra = new Random(driverSeed * 31);
        Map<UUID, PlayerQueryEvent> held = new ConcurrentHashMap<>();
        java.util.function.Consumer<PlayerQueryEvent> ask = event -> {
            if (pauseAt >= 0 && run.pausedAt < 0 && log.size() >= pauseAt) {
                run.pausedTrace = DecisionLog.trace(game);
                run.pausedAt = log.size();
                HumanPlayer asked = (HumanPlayer) game.getPlayer(event.getPlayerId());
                answers.execute(() -> {
                    // as a fork's pause takes its table down: while the game waits for this answer
                    waitOpen(asked);
                    game.end();
                });
                return;
            }
            Player player = game.getPlayer(event.getPlayerId());
            String message = event.getMessage() == null ? "" : event.getMessage();
            if (event.getQueryType() == PlayerQueryEvent.QueryType.ASK && message.contains("ulligan")
                    && player == two && run.mulligans == 0) {
                // the second seat takes one mulligan (then puts a card on the bottom)
                run.mulligans++;
                answers.execute(() -> two.setResponseBoolean(true));
                return;
            }
            if (event.getQueryType() == PlayerQueryEvent.QueryType.SELECT && message.startsWith("Play") && player == one
                    && game.getTurnNum() >= 3 && extra.nextInt(12) == 0) {
                // a client's "pass until next turn": kept in its place among the answers, as the server keeps it
                run.passUntils++;
                answers.execute(() -> {
                    if (waitOpen(one)) {
                        log.recordAction(game, one.getId(), PlayerAction.PASS_PRIORITY_UNTIL_NEXT_TURN.name(), null);
                        game.sendPlayerAction(PlayerAction.PASS_PRIORITY_UNTIL_NEXT_TURN, one.getId(), null);
                    }
                });
                return;
            }
            driver.ask(event);
        };
        game.addPlayerQueryEventListener(event -> {
            if (log.isReplay()) {
                held.put(event.getPlayerId(), event);
                return;
            }
            ask.accept(event);
        });
        log.addLiveListener((g, playerId, prompted) -> {
            run.lives++;
            run.liveTrace = DecisionLog.trace(g);
            run.liveText = StateFingerprint.text(g);
            run.liveSeat = StateFingerprint.seats(g).indexOf(playerId);
            run.livePrompted = prompted;
            PlayerQueryEvent question = held.remove(playerId);
            if (prompted && question != null) {
                ask.accept(question);
            }
        });
        AtomicReference<Throwable> failure = new AtomicReference<>();
        Thread thread = new Thread(() -> {
            try {
                RandomUtil.withRandom(new Random(SEED), () -> {
                    game.start(one.getId());
                    return null;
                });
            } catch (Throwable e) {
                failure.set(e);
            }
        }, ThreadUtils.THREAD_PREFIX_GAME + " fork test");
        thread.start();
        thread.join(GAME_TIMEOUT_MS);
        answers.shutdownNow();
        answers.awaitTermination(5, TimeUnit.SECONDS);
        if (thread.isAlive()) {
            game.setGameStopped(true);
            thread.interrupt();
            Assert.fail("the game didn't finish in time");
        }
        if (failure.get() != null) {
            throw new AssertionError("the game failed", failure.get());
        }
        return run;
    }

    /** waits, as a client's action does, until the player's question is open */
    private static boolean waitOpen(HumanPlayer player) {
        try {
            Method open = HumanPlayer.class.getDeclaredMethod("waitResponseOpen");
            open.setAccessible(true);
            return (Boolean) open.invoke(player);
        } catch (ReflectiveOperationException e) {
            throw new AssertionError(e);
        }
    }

    private static DeckCardLists deck(String creature, String spell, String land) {
        DeckCardLists list = new DeckCardLists();
        list.getCards().add(GameTraceTest.info(creature, 20));
        list.getCards().add(GameTraceTest.info(spell, 12));
        list.getCards().add(GameTraceTest.info(land, 22));
        list.getCards().add(GameTraceTest.info("Lightning Bolt", 6));
        return list;
    }
}
