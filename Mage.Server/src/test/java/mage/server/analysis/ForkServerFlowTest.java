package mage.server.analysis;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import mage.cards.decks.DeckCardInfo;
import mage.cards.decks.DeckCardLists;
import mage.cards.repository.CardInfo;
import mage.cards.repository.CardRepository;
import mage.cards.repository.CardScanner;
import mage.game.TwoPlayerDuelType;
import mage.game.TwoPlayerMatch;
import mage.game.match.MatchOptions;
import mage.player.human.HumanPlayer;
import mage.players.PlayerType;
import mage.server.Main;
import mage.server.MainManagerFactory;
import mage.server.TableController;
import mage.server.User;
import mage.server.game.GameFactory;
import mage.server.game.PlayerFactory;
import mage.server.managers.ConfigSettings;
import mage.server.managers.ManagerFactory;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPInputStream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The whole server path of admin analysis forks (docs/admin-analysis/SPEC.md 2): a real table between two human seats
 * records its fork basis and inputs to its replay; an Explorar sandbox replays them, goes live at the cursor and
 * its seats get the same client messages a WebSocket gets and answer them over the internal RPC; an agent fork
 * reserves its seats, replays, goes live, pauses with a recording product can resume from; none of them counts as a
 * running game.
 */
@Timeout(value = 6, unit = TimeUnit.MINUTES)
class ForkServerFlowTest {

    private static Path replays;
    private static ManagerFactory managers;
    private static boolean wasTestMode;

    @BeforeAll
    static void server() throws Exception {
        replays = Files.createTempDirectory("fork-replays");
        System.setProperty("xmage.replays.dir", replays.toString());
        Field testMode = Main.class.getDeclaredField("testMode");
        testMode.setAccessible(true);
        wasTestMode = testMode.getBoolean(null);
        testMode.setBoolean(null, true);
        CardScanner.scan();
        GameFactory.instance.addGameType("Two Player Duel", new TwoPlayerDuelType(), TwoPlayerMatch.class);
        PlayerFactory.instance.addPlayerType("Human", HumanPlayer.class);
        ConfigSettings config = (ConfigSettings) Proxy.newProxyInstance(ConfigSettings.class.getClassLoader(),
                new Class<?>[]{ConfigSettings.class}, (proxy, method, args) -> {
                    Class<?> type = method.getReturnType();
                    if (type == int.class || type == Integer.class) return 8;
                    if (type == long.class || type == Long.class) return 8L;
                    if (type == boolean.class || type == Boolean.class) return false;
                    if (type == String.class) return "";
                    return null;
                });
        managers = new MainManagerFactory(config);
        AnalysisForks.get().install(managers);
    }

    @org.junit.jupiter.api.AfterAll
    static void restore() throws Exception {
        // other tests (sign-in rules) behave differently in test mode
        Field testMode = Main.class.getDeclaredField("testMode");
        testMode.setAccessible(true);
        testMode.setBoolean(null, wasTestMode);
    }

    /** a seat played by this test: its user, its message buffer, and a thread that answers as plainly as it can */
    static final class Seat {
        final User user;
        final SandboxChannel channel = new SandboxChannel();
        volatile UUID gameId;
        volatile boolean answering = true;
        final List<String> methods = new ArrayList<>();
        Thread thread;

        Seat(String name) {
            user = managers.userManager().createUser(name + "-" + UUID.randomUUID().toString().substring(0, 6), "test", null).get();
            String session = "test-" + UUID.randomUUID();
            managers.sessionManager().createSession(session, channel);
            user.setSessionId(session);
            user.updateLastActivity(null);
        }

        void play() {
            thread = new Thread(() -> {
                long after = 0;
                while (!Thread.currentThread().isInterrupted()) {
                    try {
                        JsonObject page = channel.poll(after, 500);
                        after = page.get("next").getAsLong();
                        for (JsonElement element : page.getAsJsonArray("events")) {
                            JsonObject event = element.getAsJsonObject();
                            synchronized (methods) {
                                methods.add(event.get("method").getAsString());
                            }
                            if (answering) answer(event);
                        }
                        user.updateLastActivity(null);
                    } catch (InterruptedException e) {
                        return;
                    } catch (RuntimeException e) {
                        // a question that went away meanwhile
                    }
                }
            });
            thread.setDaemon(true);
            thread.start();
        }

        /** keeps the hand, passes priority, declares nothing, picks the first of a required choice */
        private void answer(JsonObject event) {
            String method = event.get("method").getAsString();
            if (event.get("objectId") == null || event.get("objectId").isJsonNull()) return;
            UUID game = UUID.fromString(event.get("objectId").getAsString());
            JsonObject data = event.has("data") && event.get("data").isJsonObject() ? event.getAsJsonObject("data") : new JsonObject();
            String message = data.has("message") && data.get("message").isJsonPrimitive() ? data.get("message").getAsString() : "";
            switch (method) {
                case "GAME_ASK":
                    user.sendPlayerBoolean(game, false);
                    break;
                case "GAME_SELECT":
                    user.sendPlayerBoolean(game, message.startsWith("Select attackers") || message.startsWith("Select blockers"));
                    break;
                case "GAME_TARGET": {
                    UUID pick = first(data.get("targets"));
                    if (pick == null && data.has("cardsView1") && data.get("cardsView1").isJsonObject()) {
                        pick = first(data.getAsJsonObject("cardsView1").keySet());
                    }
                    if (pick != null) user.sendPlayerUUID(game, pick);
                    else user.sendPlayerBoolean(game, false);
                    break;
                }
                case "GAME_CHOOSE_ABILITY":
                    if (data.has("choices") && data.get("choices").isJsonObject() && !data.getAsJsonObject("choices").keySet().isEmpty()) {
                        user.sendPlayerUUID(game, UUID.fromString(data.getAsJsonObject("choices").keySet().iterator().next()));
                    } else {
                        user.sendPlayerBoolean(game, false);
                    }
                    break;
                case "GAME_GET_AMOUNT":
                    user.sendPlayerInteger(game, data.has("min") ? data.get("min").getAsInt() : 0);
                    break;
                case "GAME_PLAY_MANA":
                case "GAME_PLAY_XMANA":
                case "GAME_CHOOSE_PILE":
                    user.sendPlayerBoolean(game, false);
                    break;
                default:
            }
        }

        private static UUID first(Object ids) {
            if (ids instanceof JsonArray && ((JsonArray) ids).size() > 0) {
                return UUID.fromString(((JsonArray) ids).get(0).getAsString());
            }
            if (ids instanceof java.util.Set && !((java.util.Set<?>) ids).isEmpty()) {
                return UUID.fromString(((java.util.Set<?>) ids).iterator().next().toString());
            }
            return null;
        }

        void stop() {
            if (thread != null) thread.interrupt();
        }

        List<String> methods() {
            synchronized (methods) {
                return new ArrayList<>(methods);
            }
        }
    }

    private static DeckCardLists deck(String land, String spell) {
        DeckCardLists list = new DeckCardLists();
        for (String[] card : new String[][]{{land, "24"}, {spell, "36"}}) {
            CardInfo info = CardRepository.instance.findPreferredCoreExpansionCard(card[0]);
            list.getCards().add(new DeckCardInfo(info.getName(), info.getCardNumber(), info.getSetCode(), Integer.parseInt(card[1])));
        }
        return list;
    }

    private static List<JsonObject> recorded(String gameId) throws Exception {
        List<JsonObject> lines = new ArrayList<>();
        Path file = replays.resolve(gameId + ".ndjson.gz");
        try (BufferedReader in = new BufferedReader(new InputStreamReader(new GZIPInputStream(Files.newInputStream(file)), StandardCharsets.UTF_8))) {
            String line;
            while ((line = in.readLine()) != null) {
                if (!line.isEmpty()) lines.add(JsonParser.parseString(line).getAsJsonObject());
            }
        }
        return lines;
    }

    private static JsonObject info(String gameId) throws Exception {
        return JsonParser.parseString(new String(Files.readAllBytes(replays.resolve(gameId + ".json")), StandardCharsets.UTF_8)).getAsJsonObject();
    }

    private static void waitFor(String what, java.util.function.BooleanSupplier condition) throws InterruptedException {
        long until = System.currentTimeMillis() + 90_000;
        while (!condition.getAsBoolean()) {
            if (System.currentTimeMillis() > until) throw new AssertionError("timed out waiting for " + what);
            Thread.sleep(100);
        }
    }

    @Test
    void recordForkInSandboxAnswerThenForkForAgentsAndPause() throws Exception {
        // a source game between two people: it records its basis and inputs
        MatchOptions options = new MatchOptions("source", "Two Player Duel", false);
        options.setDeckType("Constructed - Vintage");
        options.setWinsNeeded(1);
        options.getPlayerTypes().add(PlayerType.HUMAN);
        options.getPlayerTypes().add(PlayerType.HUMAN);
        UUID room = managers.gamesRoomManager().getMainRoomId();
        UUID tableId = managers.tableManager().createTable(room, options).getId();
        TableController table = managers.tableManager().getController(tableId).get();
        Seat ana = new Seat("ana"), bo = new Seat("bo");
        assertThat(table.joinTable(ana.user.getId(), ana.user.getName(), PlayerType.HUMAN, 1, deck("Mountain", "Shock"), "")).isTrue();
        assertThat(table.joinTable(bo.user.getId(), bo.user.getName(), PlayerType.HUMAN, 1, deck("Forest", "Giant Growth"), "")).isTrue();
        assertThat(table.changeTableStateToStarting()).isTrue();
        table.startMatch();
        UUID sourceGame = table.getMatch().getGame().getId();
        ana.play();
        bo.play();
        managers.gameManager().joinGame(sourceGame, ana.user.getId());
        managers.gameManager().joinGame(sourceGame, bo.user.getId());
        assertThat(managers.gameManager().getNumberActiveGames()).as("an ordinary game counts").isGreaterThanOrEqualTo(1);
        waitFor("the source game to reach turn 4", () -> table.getMatch().getGame() != null && table.getMatch().getGame().getTurnNum() >= 4);
        ana.stop();
        bo.stop();
        managers.tableManager().removeTable(tableId);
        waitFor("the source recording", () -> Files.exists(replays.resolve(sourceGame + ".json")));

        List<JsonObject> source = recorded(sourceGame.toString());
        assertThat(source.get(0).get("kind").getAsString()).as("the first record").isEqualTo("fork-basis");
        JsonObject basis = source.get(0).getAsJsonObject("basis");
        assertThat(basis.getAsJsonArray("seats")).hasSize(2);
        assertThat(basis.get("seed").getAsString()).isNotEmpty();
        List<JsonObject> inputs = new ArrayList<>();
        for (JsonObject line : source) {
            if ("input".equals(line.has("kind") ? line.get("kind").getAsString() : "")) inputs.add(line);
        }
        assertThat(inputs.size()).isGreaterThan(20);
        for (int i = 0; i < inputs.size(); i++) {
            assertThat(inputs.get(i).get("seq").getAsInt()).isEqualTo(i);
            assertThat(inputs.get(i).get("replayed").getAsBoolean()).isFalse();
        }
        assertThat(info(sourceGame.toString()).has("analysisFork")).isFalse();
        int cursor = inputs.size() / 2;
        // product cuts the prefix at a cursor (an answer, not an action)
        while (inputs.get(cursor).getAsJsonObject("input").has("action")) cursor++;
        JsonArray prefix = new JsonArray();
        for (int i = 0; i < cursor; i++) prefix.add(inputs.get(i));
        String askedSeat = inputs.get(cursor).get("seat").getAsString();

        // an Explorar sandbox from the cursor: replayed, live, both seats driven over the internal endpoints
        AnalysisForks forks = AnalysisForks.get();
        JsonObject request = new JsonObject();
        request.addProperty("forkId", "sandbox-" + UUID.randomUUID());
        request.addProperty("mode", "sandbox");
        request.add("basis", basis);
        request.add("inputs", prefix);
        JsonObject sandbox = forks.create(request);
        String sandboxId = sandbox.get("forkId").getAsString();
        assertThat(sandbox.get("gameId").isJsonNull()).isFalse();
        UUID sandboxGame = UUID.fromString(sandbox.get("gameId").getAsString());
        waitFor("the sandbox to go live", () -> {
            try {
                return "live".equals(forks.status(sandboxId).get("state").getAsString());
            } catch (AnalysisForks.ForkError e) {
                return false;
            }
        });
        assertThat(forks.status(sandboxId).get("inputs").getAsInt()).as("the prefix plus the hand-offs").isGreaterThanOrEqualTo(cursor);
        assertThat(managers.gameManager().getGameController()).containsKey(sandboxGame);
        assertThat(forks.isAnalysisGame(sandboxGame)).isTrue();
        // the asked seat has the game and its open question, as a WebSocket client would
        JsonObject events = forks.events(sandboxId, askedSeat, 0, 10_000);
        List<String> methods = new ArrayList<>();
        JsonObject question = null;
        long after = 0;
        for (int round = 0; round < 50 && question == null; round++) {
            for (JsonElement element : events.getAsJsonArray("events")) {
                JsonObject event = element.getAsJsonObject();
                methods.add(event.get("method").getAsString());
                if (event.get("method").getAsString().matches("GAME_(SELECT|ASK|TARGET|CHOOSE_ABILITY|PLAY_MANA|GET_AMOUNT)")) question = event;
            }
            after = events.get("next").getAsLong();
            if (question == null) events = forks.events(sandboxId, askedSeat, after, 2_000);
        }
        assertThat(methods).contains("GAME_INIT");
        assertThat(question).as("the open question after " + methods).isNotNull();
        assertThat(question.get("objectId").getAsString()).isEqualTo(sandboxGame.toString());
        int before = forks.status(sandboxId).get("inputs").getAsInt();
        JsonObject call = new JsonObject();
        String method = question.get("method").getAsString();
        // the positional parameters of the WebSocket call, session placeholder included, as the web client sends them
        JsonArray params = new JsonArray();
        params.add(sandboxGame.toString());
        params.add("");
        if ("GAME_TARGET".equals(method) && question.getAsJsonObject("data").getAsJsonArray("targets").size() > 0) {
            call.addProperty("method", "sendPlayerUUID");
            params.add(question.getAsJsonObject("data").getAsJsonArray("targets").get(0).getAsString());
        } else {
            call.addProperty("method", "sendPlayerBoolean");
            params.add("GAME_SELECT".equals(method)
                    && question.getAsJsonObject("data").get("message").getAsString().startsWith("Select"));
        }
        call.add("params", params);
        assertThat(forks.rpc(sandboxId, askedSeat, call).get("result").getAsBoolean()).isTrue();
        waitFor("the sandbox to take the answer", () -> {
            try {
                return forks.status(sandboxId).get("inputs").getAsInt() > before;
            } catch (AnalysisForks.ForkError e) {
                return false;
            }
        });
        JsonObject resync = new JsonObject();
        resync.addProperty("method", "gameRefresh");
        forks.rpc(sandboxId, askedSeat, resync);
        JsonObject concede = new JsonObject();
        concede.addProperty("method", "sendPlayerAction");
        JsonObject concedeParams = new JsonObject();
        concedeParams.addProperty("action", "CONCEDE");
        concede.add("params", concedeParams);
        try {
            forks.rpc(sandboxId, askedSeat, concede);
            throw new AssertionError("a sandbox seat conceded");
        } catch (AnalysisForks.ForkError refused) {
            assertThat(refused.status).isEqualTo(400);
        }
        forks.deleteSandbox(sandboxId);
        assertThat(forks.status(sandboxId).get("state").getAsString()).isEqualTo("stopped");
        assertThat(Files.exists(replays.resolve(sandboxGame + ".json"))).as("a sandbox records nothing").isFalse();

        // an agent fork from the same cursor: reserved seats, then live, then paused
        JsonObject agentRequest = new JsonObject();
        String forkId = "agent-" + UUID.randomUUID();
        agentRequest.addProperty("forkId", forkId);
        agentRequest.addProperty("mode", "agent");
        agentRequest.addProperty("segment", 0);
        agentRequest.add("basis", basis);
        agentRequest.add("inputs", prefix);
        JsonObject agent = forks.create(agentRequest);
        assertThat(agent.get("state").getAsString()).isEqualTo("waiting");
        UUID agentTable = UUID.fromString(agent.get("tableId").getAsString());
        String password = agent.get("password").getAsString();
        Seat pilotA = new Seat("pilot-a"), pilotB = new Seat("pilot-b");
        String seatA = basis.getAsJsonArray("seats").get(0).getAsJsonObject().get("seatKey").getAsString();
        String seatB = basis.getAsJsonArray("seats").get(1).getAsJsonObject().get("seatKey").getAsString();
        assertThat(forks.joinSeat(pilotA.user.getId(), agentTable, seatA, "wrong")).isFalse();
        assertThat(forks.joinSeat(pilotA.user.getId(), agentTable, seatA, password)).isTrue();
        assertThat(forks.joinSeat(pilotA.user.getId(), agentTable, seatA, password)).as("again").isTrue();
        assertThat(forks.joinSeat(pilotB.user.getId(), agentTable, seatA, password)).as("a taken seat").isFalse();
        assertThat(managers.tableManager().getController(agentTable).get()
                .joinTable(pilotB.user.getId(), "x", PlayerType.HUMAN, 1, new DeckCardLists(), password)).as("only reserved seats").isFalse();
        assertThat(forks.joinSeat(pilotB.user.getId(), agentTable, seatB, password)).isTrue();
        waitFor("the agent fork's game", () -> {
            try {
                return !forks.status(forkId).get("gameId").isJsonNull();
            } catch (AnalysisForks.ForkError e) {
                return false;
            }
        });
        UUID agentGame = UUID.fromString(forks.status(forkId).get("gameId").getAsString());
        pilotA.answering = false;
        pilotB.answering = false;
        pilotA.play();
        pilotB.play();
        managers.gameManager().joinGame(agentGame, pilotA.user.getId());
        managers.gameManager().joinGame(agentGame, pilotB.user.getId());
        waitFor("the agent fork to go live", () -> {
            try {
                return "live".equals(forks.status(forkId).get("state").getAsString());
            } catch (AnalysisForks.ForkError e) {
                return false;
            }
        });
        int activeWithFork = managers.gameManager().getNumberActiveGames();
        assertThat(forks.isAnalysisGame(agentGame)).isTrue();
        assertThat(activeWithFork).as("forks are never running games for a drain")
                .isEqualTo(managers.gameManager().getGameController().size()
                        - (int) managers.gameManager().getGameController().keySet().stream().filter(forks::isAnalysisGame).count());
        waitFor("the pilots to get their question", () -> pilotA.methods().stream().anyMatch(m -> m.matches("GAME_(SELECT|ASK|TARGET)"))
                || pilotB.methods().stream().anyMatch(m -> m.matches("GAME_(SELECT|ASK|TARGET)")));
        JsonObject paused = forks.pause(forkId);
        assertThat(paused.get("state").getAsString()).isEqualTo("paused");
        pilotA.stop();
        pilotB.stop();
        waitFor("the paused recording", () -> Files.exists(replays.resolve(agentGame + ".json")));
        JsonObject forkInfo = info(agentGame.toString());
        JsonObject analysisFork = forkInfo.getAsJsonObject("analysisFork");
        assertThat(analysisFork.get("forkId").getAsString()).isEqualTo(forkId);
        assertThat(analysisFork.get("status").getAsString()).isEqualTo("paused");
        assertThat(analysisFork.get("prefixInputs").getAsInt()).isEqualTo(cursor);
        assertThat(analysisFork.getAsJsonArray("seats")).hasSize(2);
        List<JsonObject> forkLines = recorded(agentGame.toString());
        assertThat(forkLines.get(0).get("kind").getAsString()).isEqualTo("fork-basis");
        List<JsonObject> forkInputs = new ArrayList<>();
        boolean liveMarker = false;
        int framesBeforeLive = 0;
        for (JsonObject line : forkLines) {
            String kind = line.has("kind") ? line.get("kind").getAsString() : "";
            if ("input".equals(kind)) forkInputs.add(line);
            if ("fork-live".equals(kind)) liveMarker = true;
            if (line.has("view") && !liveMarker) framesBeforeLive++;
        }
        assertThat(liveMarker).isTrue();
        assertThat(framesBeforeLive).as("the replayed start shows nothing").isZero();
        for (int i = 0; i < cursor; i++) {
            assertThat(forkInputs.get(i).get("replayed").getAsBoolean()).isTrue();
            assertThat(forkInputs.get(i).get("trace").getAsString()).as("input " + i + " at its recorded trace")
                    .isEqualTo(inputs.get(i).get("trace").getAsString());
        }
        assertThat(forkInputs.get(cursor).getAsJsonObject("input").get("action").getAsString()).as("the hand-off is kept")
                .isEqualTo("HAND_OFF");
        assertThat(managers.tableManager().getController(agentTable)).isEmpty();
    }
}
