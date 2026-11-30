package mage.server.analysis;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import mage.constants.ManaType;
import mage.constants.PlayerAction;
import mage.game.Game;
import mage.game.GameOptions;
import mage.game.Table;
import mage.game.match.Match;
import mage.game.match.MatchImpl;
import mage.game.match.MatchOptions;
import mage.game.trace.DecisionLog;
import mage.game.trace.StateFingerprint;
import mage.players.Player;
import mage.players.net.UserData;
import mage.server.DisconnectReason;
import mage.server.TableController;
import mage.server.User;
import mage.server.game.GameController;
import mage.server.managers.ManagerFactory;
import mage.server.replay.ReplayInfo;
import org.apache.log4j.Logger;

import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Admin analysis forks and Explorar sandboxes (docs/admin-analysis/SPEC.md 1 and 2): a game is (basis, inputs).
 * Every forkable game records its basis and its human seats' inputs; a fork starts a new game from a basis, replays
 * the inputs before its cursor (no clocks, no client sees it), checks that each input is taken at its recorded trace,
 * then hands the game to its pilots. Forks and sandboxes never count: not in health's game counts, career, rating,
 * stats, history or tournaments.
 */
public final class AnalysisForks {

    private static final Logger logger = Logger.getLogger(AnalysisForks.class);
    private static final AnalysisForks INSTANCE = new AnalysisForks();

    public static final String AGENT = "agent";
    public static final String SANDBOX = "sandbox";

    static final long SANDBOX_IDLE_MS = TimeUnit.MINUTES.toMillis(30);
    private static final int MAX_FINISHED = 500;
    private static final int MAX_RECORDINGS = 512;

    public static AnalysisForks get() {
        return INSTANCE;
    }

    /** A request the engine refuses: HTTP status, error code (SPEC 1), the input seq when one is to blame. */
    public static final class ForkError extends Exception {
        public final int status;
        public final String code;
        public final Integer seq;

        public ForkError(int status, String code, String message, Integer seq) {
            super(message);
            this.status = status;
            this.code = code;
            this.seq = seq;
        }

        public JsonObject toJson() {
            JsonObject error = new JsonObject();
            error.addProperty("code", code);
            error.addProperty("message", getMessage());
            if (seq != null) error.addProperty("seq", seq);
            return error;
        }
    }

    /** What a game's replay recorder writes for it: the basis, the inputs, and for a fork its status. */
    public static final class Recording {
        private final JsonObject basis;
        private final DecisionLog log;
        private final Fork fork;

        Recording(JsonObject basis, DecisionLog log, Fork fork) {
            this.basis = basis;
            this.log = log;
            this.fork = fork;
        }

        /** the fork-basis record's {@code basis} */
        public JsonObject basis() {
            return basis;
        }

        /** the log whose entries are the input records; null for a game that can't be forked */
        public DecisionLog log() {
            return log;
        }

        /** an Explorar sandbox: nothing is recorded */
        public boolean isSandbox() {
            return fork != null && fork.sandbox;
        }

        public boolean isFork() {
            return fork != null;
        }

        /** for a fork's recording: the inputs replayed before play went live */
        public int prefixInputs() {
            return fork == null ? 0 : fork.prefix.size();
        }

        /** the fork's {@link ReplayInfo#analysisFork}, with its status as the game ends now; null for a normal game */
        public ReplayInfo.AnalysisFork describe(Game game) {
            if (fork == null) {
                return null;
            }
            ReplayInfo.AnalysisFork info = new ReplayInfo.AnalysisFork();
            info.forkId = fork.forkId;
            info.segment = fork.segment;
            info.mode = fork.mode;
            info.prefixInputs = fork.prefix.size();
            info.status = fork.recordingStatus();
            if (fork.log != null && fork.log.getDivergedAt() >= 0) {
                info.divergedSeq = fork.log.getDivergedAt();
            }
            for (ForkBasis.Seat seat : fork.seats) {
                ReplayInfo.ForkSeat row = new ReplayInfo.ForkSeat();
                row.seatKey = seat.seatKey;
                UUID playerId = fork.seatPlayer.get(seat.seatKey);
                row.playerId = playerId == null ? null : playerId.toString();
                Player player = playerId == null || game == null ? null : game.getPlayer(playerId);
                row.name = player == null ? seat.name : player.getName();
                info.seats.add(row);
            }
            return info;
        }
    }

    /** One fork (or sandbox) segment. */
    static final class Fork {
        final String forkId;
        final String mode;
        final boolean sandbox;
        final int segment;
        final JsonObject basis;
        final List<ForkBasis.Seat> seats;
        final List<DecisionLog.Decision> prefix;
        final List<String> traces;
        final String password = UUID.randomUUID().toString();
        final long createdAt = System.currentTimeMillis();
        volatile UUID tableId;
        volatile UUID roomId;
        volatile UUID gameId;
        volatile DecisionLog log;
        /** the final state, once the fork is over */
        volatile String terminal;
        /** stopped or paused, asked for before the game was taken down */
        volatile String requestedEnd;
        volatile ForkError error;
        volatile long lastActivity = System.currentTimeMillis();
        final Map<String, UUID> seatUser = new ConcurrentHashMap<>();
        final Map<String, UUID> seatPlayer = new ConcurrentHashMap<>();
        /** the pilots' own settings, given back when play goes live */
        final Map<UUID, UserData> pilotData = new ConcurrentHashMap<>();
        final Map<String, SandboxChannel> channels = new ConcurrentHashMap<>();
        final Map<String, String> sessions = new ConcurrentHashMap<>();

        Fork(String forkId, String mode, int segment, JsonObject basis, List<ForkBasis.Seat> seats,
             List<DecisionLog.Decision> prefix, List<String> traces) {
            this.forkId = forkId;
            this.mode = mode;
            this.sandbox = SANDBOX.equals(mode);
            this.segment = segment;
            this.basis = basis;
            this.seats = seats;
            this.prefix = prefix;
            this.traces = traces;
        }

        ForkBasis.Seat seat(String seatKey) {
            for (ForkBasis.Seat seat : seats) {
                if (seat.seatKey.equals(seatKey)) return seat;
            }
            return null;
        }

        String state() {
            if (terminal != null) return terminal;
            if (gameId == null) return "waiting";
            DecisionLog current = log;
            return current != null && current.isReplay() ? "replaying" : "live";
        }

        /** the status a recording finished now gets */
        String recordingStatus() {
            if (requestedEnd != null) return requestedEnd;
            if (log != null && log.getDivergedAt() >= 0) return "diverged";
            return "ended";
        }

        int inputs() {
            DecisionLog current = log;
            if (current == null) return 0;
            return current.isReplay() ? current.used() : current.size();
        }
    }

    private volatile ManagerFactory managers;
    private final Map<String, Fork> forks = new ConcurrentHashMap<>();
    private final Map<UUID, Fork> byTable = new ConcurrentHashMap<>();
    private final Map<UUID, Fork> byGame = new ConcurrentHashMap<>();
    /** bases of games about to start, until their recorders take them */
    private final Map<UUID, Recording> recordings = Collections.synchronizedMap(new LinkedHashMap<UUID, Recording>() {
        @Override
        protected boolean removeEldestEntry(Map.Entry<UUID, Recording> eldest) {
            return size() > MAX_RECORDINGS;
        }
    });
    private ScheduledExecutorService sweeper;

    AnalysisForks() {
    }

    /** At server start: the managers forks use, the idle sandbox sweep and the shutdown pause (SPEC 2.2). */
    public synchronized void install(ManagerFactory managers) {
        this.managers = managers;
        if (sweeper == null) {
            sweeper = Executors.newSingleThreadScheduledExecutor(r -> {
                Thread thread = new Thread(r, "Analysis forks");
                thread.setDaemon(true);
                return thread;
            });
            sweeper.scheduleAtFixedRate(this::sweep, 30, 30, TimeUnit.SECONDS);
            Runtime.getRuntime().addShutdownHook(new Thread(this::shutdown, "Analysis forks shutdown"));
        }
    }

    // ------------------------------------------------------------------ lookups for the rest of the server

    public boolean isForkTable(UUID tableId) {
        return tableId != null && byTable.containsKey(tableId);
    }

    /** a running or finished fork's or sandbox's game: never in activeGames/gamesRunning */
    public boolean isAnalysisGame(UUID gameId) {
        return gameId != null && byGame.containsKey(gameId);
    }

    /** what the game's replay recorder writes (and takes it): null when nothing */
    public Recording recordingFor(Game game) {
        return game == null ? null : recordings.remove(game.getId());
    }

    // ------------------------------------------------------------------ game start hooks (TableController)

    /** Before a fork's game deals: its players sit in the source game's order. */
    public void beforeGame(TableController controller) {
        Fork fork = byTable.get(controller.getTable().getId());
        if (fork == null || !(controller.getMatch() instanceof MatchImpl)) return;
        List<UUID> seating = new ArrayList<>();
        for (ForkBasis.Seat seat : fork.seats) {
            seating.add(fork.seatPlayer.get(seat.seatKey));
        }
        ((MatchImpl) controller.getMatch()).setFixedSeating(seating);
    }

    /**
     * The last start hook (players seated, options final): a fork replays its basis and prefix; a forkable game gets a
     * known seed (chosen here when it has none, and not told to the players) and records its inputs.
     *
     * @return the player who chooses to play first (a fork: the source game's)
     */
    public UUID prepareGame(TableController controller, GameOptions options, UUID chooser) {
        Match match = controller.getMatch();
        Game game = match == null ? null : match.getGame();
        if (game == null) return chooser;
        Fork fork = byTable.get(controller.getTable().getId());
        if (fork != null) {
            return prepareFork(fork, game, options);
        }
        try {
            if (game.getPlayers().values().stream().noneMatch(Player::isHuman)) return chooser;
            String unsupported = ForkBasis.unsupported(game, options);
            if (unsupported != null) {
                recordings.put(game.getId(), new Recording(ForkBasis.unsupportedBasis(game, match, unsupported), null, null));
                return chooser;
            }
            if (options.seed == null) {
                options.seed = new SecureRandom().nextLong();
                options.quietSeed = true;
            }
            JsonObject basis = ForkBasis.build(game, match, options.seed, chooser);
            DecisionLog log = DecisionLog.forkable();
            options.decisions = log;
            recordings.put(game.getId(), new Recording(basis, log, null));
        } catch (RuntimeException e) {
            // forks are an extra: never stop a game over them
            logger.warn("Analysis: game " + game.getId() + " can't be recorded for forks: " + e);
        }
        return chooser;
    }

    private UUID prepareFork(Fork fork, Game game, GameOptions options) {
        options.seed = ForkBasis.seed(fork.basis);
        options.quietSeed = true;
        options.rollbackTurnsAllowed = false;
        options.setup = null;
        options.resumeFrom = null;
        options.hostedLine = null;
        options.turnSnapshots = null;
        options.durableRecoveryBarrier = false;
        options.championship = null;
        options.trace = null;
        DecisionLog log = DecisionLog.continuing(fork.prefix, fork.traces);
        options.decisions = log;
        fork.log = log;
        fork.gameId = game.getId();
        byGame.put(game.getId(), fork);
        List<UUID> order = StateFingerprint.seats(game);
        for (int i = 0; i < fork.seats.size(); i++) {
            ForkBasis.Seat seat = fork.seats.get(i);
            UUID playerId = order.get(i);
            if (!playerId.equals(fork.seatPlayer.get(seat.seatKey))) {
                throw new IllegalStateException("The fork's seats are not in the source game's order");
            }
            Player player = game.getPlayer(playerId);
            fork.pilotData.put(playerId, player.getUserData());
            if (log.isReplay()) {
                // the recorded player's settings decide which questions the replay is asked
                player.setUserData(seat.userData());
            }
        }
        recordings.put(game.getId(), new Recording(fork.basis, log, fork));
        int chooserSeat = ForkBasis.chooserSeat(fork.basis);
        return chooserSeat < 0 ? null : order.get(chooserSeat);
    }

    /**
     * A fork's replayed start ran out (game thread): each seat gets its pilot's settings back and forgets the recorded
     * player's pass-until and automatic choices. Kept in the log too, so a fork of this fork replays it the same.
     */
    public void handedOff(Game game) {
        Fork fork = byGame.get(game.getId());
        if (fork == null || fork.log == null) return;
        for (ForkBasis.Seat seat : fork.seats) {
            UUID playerId = fork.seatPlayer.get(seat.seatKey);
            UserData pilot = playerId == null ? null : fork.pilotData.get(playerId);
            if (pilot == null) continue;
            DecisionLog.Decision handOff = fork.log.recordAction(game, playerId, DecisionLog.HAND_OFF,
                    new com.google.gson.Gson().toJson(pilot));
            if (handOff != null) {
                DecisionLog.applyAction(game, playerId, handOff);
            }
            // the pilot's own object again (a browser seat's settings stay live)
            Player player = game.getPlayer(playerId);
            if (player != null) player.setUserData(pilot);
        }
        logger.info("Analysis fork " + fork.forkId + " is live after " + fork.prefix.size() + " replayed inputs");
    }

    /** A fork's game ended (it is never followed by another). */
    public void gameEnded(TableController controller, Game game) {
        Fork fork = byTable.get(controller.getTable().getId());
        if (fork == null) return;
        finish(fork);
    }

    private void finish(Fork fork) {
        synchronized (fork) {
            if (fork.terminal != null) return;
            DecisionLog log = fork.log;
            if (log != null && log.getDivergedAt() >= 0) {
                fork.terminal = "diverged";
                fork.error = new ForkError(409, ForkBasis.DIVERGED, String.valueOf(log.getFailure()), log.getDivergedAt());
            } else if (log != null && log.getFailure() != null && log.isReplay()) {
                fork.terminal = "failed";
                fork.error = new ForkError(500, "fork_failed", log.getFailure(), null);
            } else {
                fork.terminal = fork.requestedEnd != null ? fork.requestedEnd : "ended";
            }
        }
        if (fork.sandbox) dropSandboxUsers(fork);
        // the finished table isn't in any room: take it down once its match has closed
        ManagerFactory m = managers;
        UUID tableId = fork.tableId;
        if (m != null && tableId != null) {
            m.threadExecutor().getTimeoutExecutor().schedule(() -> {
                try {
                    m.tableManager().removeTable(tableId);
                } catch (RuntimeException e) {
                    logger.warn("Analysis fork " + fork.forkId + ": removing its finished table failed: " + e);
                }
            }, 10, TimeUnit.SECONDS);
        }
        trimFinished();
    }

    // ------------------------------------------------------------------ fork API (internal HTTP, SPEC 2.2)

    /** POST /internal/analysis/fork */
    public JsonObject create(JsonObject request) throws ForkError {
        String forkId = string(request, "forkId");
        if (forkId == null || !forkId.matches("[A-Za-z0-9_-]{1,80}")) {
            throw new ForkError(400, "invalid_request", "forkId is required (letters, digits, - and _)", null);
        }
        String mode = string(request, "mode");
        if (!AGENT.equals(mode) && !SANDBOX.equals(mode)) {
            throw new ForkError(400, "invalid_request", "mode is agent or sandbox", null);
        }
        int segment = request.has("segment") && !request.get("segment").isJsonNull() ? request.get("segment").getAsInt() : 0;
        if (!request.has("basis") || !request.get("basis").isJsonObject()) {
            throw new ForkError(422, ForkBasis.LEGACY, "This game has no fork basis: it was recorded before forks existed", null);
        }
        JsonObject basis = request.getAsJsonObject("basis");
        if (basis.has("unsupported")) {
            String code = basis.get("unsupported").getAsString();
            throw new ForkError(422, code, ForkBasis.AI_SEAT.equals(code)
                    ? "Games with a computer seat can't be forked" : "This game can't be forked (" + code + ")", null);
        }
        List<ForkBasis.Seat> seats;
        try {
            if (!basis.has("version") || basis.get("version").getAsInt() != ForkBasis.VERSION || !basis.has("seed")) {
                throw new IllegalArgumentException("unknown basis");
            }
            ForkBasis.seed(basis);
            seats = ForkBasis.seats(basis);
            ForkBasis.matchOptions(basis, "check", "");
        } catch (RuntimeException e) {
            throw new ForkError(422, ForkBasis.LEGACY, "The fork basis can't be used: " + e.getMessage(), null);
        }
        List<DecisionLog.Decision> prefix = new ArrayList<>();
        List<String> traces = new ArrayList<>();
        JsonArray inputs = request.has("inputs") && request.get("inputs").isJsonArray() ? request.getAsJsonArray("inputs") : new JsonArray();
        for (int i = 0; i < inputs.size(); i++) {
            JsonObject record;
            DecisionLog.Decision decision;
            try {
                record = inputs.get(i).getAsJsonObject();
                if (record.get("seq").getAsInt() != i) {
                    throw new IllegalArgumentException("inputs must be the records of seq 0 to " + (inputs.size() - 1) + ", in order");
                }
                decision = DecisionLog.Decision.fromJson(record.getAsJsonObject("input"));
            } catch (RuntimeException e) {
                throw new ForkError(400, "invalid_request", "Input " + i + " is invalid: " + e.getMessage(), i);
            }
            if (DecisionLog.ROLLBACK.equals(decision.action)) {
                throw new ForkError(422, ForkBasis.ROLLBACK, "The cursor is after a turn rollback, which can't be replayed", i);
            }
            prefix.add(decision);
            traces.add(record.has("trace") && !record.get("trace").isJsonNull() ? record.get("trace").getAsString() : null);
        }
        if (request.has("seats") && request.get("seats").isJsonArray()) {
            Set<String> asked = new HashSet<>();
            for (JsonElement seat : request.getAsJsonArray("seats")) {
                asked.add(seat.getAsJsonObject().get("seatKey").getAsString());
            }
            Set<String> recorded = new HashSet<>();
            seats.forEach(seat -> recorded.add(seat.seatKey));
            if (!asked.equals(recorded)) {
                throw new ForkError(400, "invalid_request", "seats must be the basis's seats " + recorded, null);
            }
        }
        ManagerFactory m = requireManagers();
        Fork fork;
        synchronized (this) {
            Fork existing = forks.get(forkId);
            if (existing != null && existing.terminal == null) {
                if (existing.segment == segment && existing.mode.equals(mode)) {
                    return view(existing); // the same request again
                }
                throw new ForkError(409, "fork_active", "Fork " + forkId + " is running; stop or pause it first", null);
            }
            fork = new Fork(forkId, mode, segment, basis, seats, prefix, traces);
            MatchOptions options = ForkBasis.matchOptions(basis, "Analysis fork " + forkId, fork.password);
            Table table = m.tableManager().createTable(m.gamesRoomManager().getMainRoomId(), options);
            fork.tableId = table.getId();
            fork.roomId = m.gamesRoomManager().getMainRoomId();
            byTable.put(table.getId(), fork);
            forks.put(forkId, fork);
        }
        logger.info("Analysis fork " + forkId + " (" + mode + ", segment " + segment + ") created: table " + fork.tableId
                + ", " + prefix.size() + " inputs to replay");
        if (fork.sandbox) {
            try {
                seatSandbox(m, fork);
            } catch (Exception e) {
                drop(fork, "failed");
                if (e instanceof ForkError) throw (ForkError) e;
                logger.error("Analysis sandbox " + forkId + " could not start", e);
                throw new ForkError(500, "fork_failed", "The sandbox could not start: " + e.getMessage(), null);
            }
        }
        return view(fork);
    }

    /** GET /internal/analysis/fork/:forkId */
    public JsonObject status(String forkId) throws ForkError {
        return view(fork(forkId));
    }

    /** POST /internal/analysis/fork/:forkId/stop */
    public JsonObject stop(String forkId) throws ForkError {
        Fork fork = fork(forkId);
        drop(fork, "stopped");
        return view(fork);
    }

    /** POST /internal/analysis/fork/:forkId/pause: ends it as resumable (product starts the next segment) */
    public JsonObject pause(String forkId) throws ForkError {
        Fork fork = fork(forkId);
        if (fork.sandbox) {
            throw new ForkError(409, "invalid_request", "A sandbox can't be paused", null);
        }
        drop(fork, "paused");
        return view(fork);
    }

    /** DELETE /internal/analysis/sandbox/:forkId */
    public JsonObject deleteSandbox(String forkId) throws ForkError {
        Fork fork = sandbox(forkId);
        drop(fork, "stopped");
        return view(fork);
    }

    private Fork fork(String forkId) throws ForkError {
        Fork fork = forkId == null ? null : forks.get(forkId);
        if (fork == null) {
            throw new ForkError(404, "fork_not_found", "No fork " + forkId + " on this engine", null);
        }
        return fork;
    }

    private Fork sandbox(String forkId) throws ForkError {
        Fork fork = fork(forkId);
        if (!fork.sandbox) {
            throw new ForkError(404, "fork_not_found", forkId + " is not a sandbox", null);
        }
        return fork;
    }

    /** takes the fork's game and table down, its recording finished with {@code status} */
    private void drop(Fork fork, String status) {
        synchronized (fork) {
            if (fork.terminal != null) return;
            fork.requestedEnd = status;
        }
        ManagerFactory m = managers;
        if (m != null && fork.tableId != null) {
            try {
                m.tableManager().removeTable(fork.tableId);
            } catch (RuntimeException e) {
                logger.warn("Analysis fork " + fork.forkId + ": removing its table failed: " + e);
            }
        }
        synchronized (fork) {
            if (fork.terminal == null) {
                DecisionLog log = fork.log;
                fork.terminal = log != null && log.getDivergedAt() >= 0 ? "diverged" : status;
            }
        }
        if (fork.sandbox) dropSandboxUsers(fork);
        trimFinished();
    }

    JsonObject view(Fork fork) {
        JsonObject out = new JsonObject();
        out.addProperty("forkId", fork.forkId);
        out.addProperty("mode", fork.mode);
        out.addProperty("segment", fork.segment);
        out.addProperty("state", fork.state());
        out.addProperty("tableId", fork.tableId == null ? null : fork.tableId.toString());
        out.addProperty("roomId", fork.roomId == null ? null : fork.roomId.toString());
        out.addProperty("gameId", fork.gameId == null ? null : fork.gameId.toString());
        if (!fork.sandbox) out.addProperty("password", fork.password);
        out.addProperty("inputs", fork.inputs());
        out.addProperty("prefixInputs", fork.prefix.size());
        JsonArray seats = new JsonArray();
        for (ForkBasis.Seat seat : fork.seats) {
            JsonObject row = new JsonObject();
            row.addProperty("seatKey", seat.seatKey);
            row.addProperty("name", seat.name);
            row.addProperty("joined", fork.seatUser.containsKey(seat.seatKey));
            UUID playerId = fork.seatPlayer.get(seat.seatKey);
            row.addProperty("playerId", playerId == null ? null : playerId.toString());
            seats.add(row);
        }
        out.add("seats", seats);
        if (fork.error != null) out.add("error", fork.error.toJson());
        return out;
    }

    // ------------------------------------------------------------------ agent seats (roomJoinTable forkSeat)

    /**
     * A user takes a fork's reserved seat ({@code roomJoinTable} with {@code forkSeat} and the fork's password). The
     * match starts when both seats are taken. Joining the same seat again is fine.
     */
    public boolean joinSeat(UUID userId, UUID tableId, String seatKey, String password) {
        Fork fork = tableId == null ? null : byTable.get(tableId);
        if (fork == null || fork.sandbox || userId == null || seatKey == null || !fork.password.equals(password)) {
            return false;
        }
        boolean start;
        try {
            Boolean taken = takeSeat(fork, userId, ForkBasis.seatKey(seatKey), null);
            if (taken == null) return false;
            start = taken;
        } catch (Exception e) {
            logger.warn("Analysis fork " + fork.forkId + ": seat " + seatKey + " could not be taken: " + e);
            return false;
        }
        if (start) {
            requireManagersQuietly().threadExecutor().getCallExecutor().execute(() -> startMatch(fork));
        }
        return true;
    }

    /** @return null when the seat can't be taken, else whether every seat is taken now */
    private Boolean takeSeat(Fork fork, UUID userId, String seatKey, String name) throws Exception {
        synchronized (fork) {
            ForkBasis.Seat seat = fork.seat(seatKey);
            if (seat == null || fork.terminal != null) return null;
            ManagerFactory m = requireManagers();
            TableController controller = m.tableManager().getController(fork.tableId).orElse(null);
            User user = m.userManager().getUser(userId).orElse(null);
            if (controller == null || user == null) return null;
            // a pilot who left the table before it started frees the seat
            for (String key : new ArrayList<>(fork.seatUser.keySet())) {
                if (!controller.getUserPlayerMap().containsKey(fork.seatUser.get(key))) {
                    fork.seatUser.remove(key);
                    fork.seatPlayer.remove(key);
                }
            }
            UUID holder = fork.seatUser.get(seatKey);
            if (holder != null) return holder.equals(userId) ? Boolean.FALSE : null;
            if (fork.seatUser.containsValue(userId)) return null;
            if (!controller.joinAnalysisSeat(userId, name == null ? user.getName() : name, seat.deck)) return null;
            fork.seatUser.put(seatKey, userId);
            fork.seatPlayer.put(seatKey, controller.getUserPlayerMap().get(userId));
            fork.lastActivity = System.currentTimeMillis();
            return fork.seatUser.size() == fork.seats.size();
        }
    }

    private void startMatch(Fork fork) {
        try {
            ManagerFactory m = requireManagers();
            TableController controller = m.tableManager().getController(fork.tableId).orElse(null);
            if (controller == null || !controller.changeTableStateToStarting()) {
                throw new IllegalStateException("the fork's table is not ready");
            }
            controller.startMatch();
            if (controller.getMatch().getGame() == null || !isAnalysisGame(controller.getMatch().getGame().getId())) {
                throw new IllegalStateException("the fork's game did not start");
            }
        } catch (Exception e) {
            logger.error("Analysis fork " + fork.forkId + " could not start", e);
            fork.error = new ForkError(500, "fork_failed", "The fork's game could not start: " + e.getMessage(), null);
            drop(fork, "failed");
        }
    }

    // ------------------------------------------------------------------ sandbox seats (SPEC 2.3)

    private void seatSandbox(ManagerFactory m, Fork fork) throws Exception {
        String tag = fork.forkId.length() > 8 ? fork.forkId.substring(0, 8) : fork.forkId;
        for (int i = 0; i < fork.seats.size(); i++) {
            ForkBasis.Seat seat = fork.seats.get(i);
            String userName = "explore-" + tag + "-" + i + "-" + Integer.toHexString(new SecureRandom().nextInt());
            User user = m.userManager().createUser(userName, "analysis-sandbox", null)
                    .orElseThrow(() -> new IllegalStateException("no sandbox user"));
            String sessionId = "analysis-" + UUID.randomUUID();
            SandboxChannel channel = new SandboxChannel();
            m.sessionManager().createSession(sessionId, channel);
            user.setSessionId(sessionId);
            user.updateLastActivity(null);
            fork.channels.put(seat.seatKey, channel);
            fork.sessions.put(seat.seatKey, sessionId);
            // the seat plays under the recorded player's name
            if (takeSeat(fork, user.getId(), seat.seatKey, seat.name) == null) {
                throw new IllegalStateException("sandbox seat " + seat.seatKey + " could not be taken");
            }
        }
        startMatch(fork);
        if (fork.terminal != null) {
            throw fork.error != null ? fork.error : new ForkError(500, "fork_failed", "The sandbox could not start", null);
        }
        UUID gameId = fork.gameId;
        GameController game = m.gameManager().getGameController().get(gameId);
        for (UUID userId : fork.seatUser.values()) {
            m.gameManager().joinGame(gameId, userId);
            if (game != null) m.chatManager().joinChat(game.getChatId(), userId);
        }
    }

    /** GET /internal/analysis/sandbox/:forkId/seats/:seatKey/events */
    public JsonObject events(String forkId, String seatKey, long after, long waitMs) throws ForkError, InterruptedException {
        Fork fork = sandbox(forkId);
        SandboxChannel channel = fork.channels.get(ForkBasis.seatKey(seatKey));
        if (channel == null) throw new ForkError(404, "seat_not_found", "No seat " + seatKey, null);
        touch(fork);
        JsonObject out = channel.poll(after, Math.min(25000, Math.max(0, waitMs)));
        out.addProperty("forkState", fork.state());
        return out;
    }

    /** POST /internal/analysis/sandbox/:forkId/seats/:seatKey/rpc {method, params} */
    public JsonObject rpc(String forkId, String seatKey, JsonObject call) throws ForkError {
        Fork fork = sandbox(forkId);
        String key = ForkBasis.seatKey(seatKey);
        UUID userId = fork.seatUser.get(key);
        SandboxChannel channel = fork.channels.get(key);
        ManagerFactory m = requireManagers();
        User user = userId == null ? null : m.userManager().getUser(userId).orElse(null);
        UUID gameId = fork.gameId;
        if (user == null || channel == null || gameId == null || fork.terminal != null) {
            throw new ForkError(409, "sandbox_closed", "The sandbox seat is not playing", null);
        }
        touch(fork);
        String method = string(call, "method");
        JsonObject params = params(method, call.get("params"));
        JsonElement data = params.get("data");
        Object result = Boolean.TRUE;
        try {
            switch (method == null ? "" : method) {
                case "sendPlayerUUID":
                    channel.answered();
                    user.sendPlayerUUID(gameId, data == null || data.isJsonNull() ? null : UUID.fromString(data.getAsString()));
                    break;
                case "sendPlayerString":
                    channel.answered();
                    user.sendPlayerString(gameId, data == null || data.isJsonNull() ? null : data.getAsString());
                    break;
                case "sendPlayerBoolean":
                    channel.answered();
                    user.sendPlayerBoolean(gameId, data.getAsBoolean());
                    break;
                case "sendPlayerInteger":
                    channel.answered();
                    user.sendPlayerInteger(gameId, data.getAsInt());
                    break;
                case "sendPlayerManaType":
                    channel.answered();
                    user.sendPlayerManaType(gameId, UUID.fromString(params.get("playerId").getAsString()),
                            ManaType.valueOf(data.getAsString()));
                    break;
                case "sendPlayerAction": {
                    PlayerAction action = PlayerAction.valueOf(params.get("action").getAsString());
                    if (!sandboxAction(action)) {
                        throw new ForkError(400, "invalid_request", action + " is not available in a sandbox", null);
                    }
                    Object value = null;
                    if (data != null && !data.isJsonNull()) {
                        String text = data.getAsString();
                        try {
                            value = UUID.fromString(text);
                        } catch (IllegalArgumentException notId) {
                            value = text;
                        }
                    }
                    m.gameManager().sendPlayerAction(action, gameId, userId, value);
                    break;
                }
                case "gameJoin":
                case "gameRefresh":
                case "gameResync":
                case "gameStateResync": {
                    GameController controller = m.gameManager().getGameController().get(gameId);
                    result = controller != null && controller.resyncSeat(userId);
                    channel.resendQuestion();
                    break;
                }
                default:
                    throw new ForkError(400, "invalid_request", "Unknown sandbox method " + method, null);
            }
        } catch (ForkError e) {
            throw e;
        } catch (RuntimeException e) {
            throw new ForkError(400, "invalid_request", "Invalid " + method + " call: " + e.getMessage(), null);
        }
        JsonObject out = new JsonObject();
        out.add("result", com.google.gson.JsonParser.parseString(new com.google.gson.Gson().toJson(result)));
        return out;
    }

    /**
     * A sandbox call's parameters by name: {@code params} is either an object ({@code {data, playerId, action}}) or
     * the positional array the WebSocket call takes (session placeholder included), e.g. {@code sendPlayerBoolean}
     * {@code [gameId, '', true]}, {@code sendPlayerManaType} {@code [gameId, playerId, '', 'RED']},
     * {@code sendPlayerAction} {@code [action, gameId, '', data?]}.
     */
    static JsonObject params(String method, JsonElement params) {
        if (params != null && params.isJsonObject()) {
            return params.getAsJsonObject();
        }
        JsonObject named = new JsonObject();
        if (params == null || !params.isJsonArray()) {
            return named;
        }
        JsonArray list = params.getAsJsonArray();
        String[] names;
        if ("sendPlayerManaType".equals(method)) {
            names = new String[]{"gameId", "playerId", "sessionId", "data"};
        } else if ("sendPlayerAction".equals(method)) {
            names = new String[]{"action", "gameId", "sessionId", "data"};
        } else {
            names = new String[]{"gameId", "sessionId", "data"};
        }
        for (int i = 0; i < names.length && i < list.size(); i++) {
            named.add(names[i], list.get(i));
        }
        return named;
    }

    /** the player actions a sandbox seat may send: no concession, rollback or hand permissions */
    static boolean sandboxAction(PlayerAction action) {
        return action == PlayerAction.UNDO || DecisionLog.replayable(action);
    }

    private void touch(Fork fork) {
        fork.lastActivity = System.currentTimeMillis();
        ManagerFactory m = managers;
        if (m == null) return;
        for (UUID userId : fork.seatUser.values()) {
            m.userManager().getUser(userId).ifPresent(user -> user.updateLastActivity(null));
        }
    }

    private void dropSandboxUsers(Fork fork) {
        ManagerFactory m = managers;
        fork.channels.values().forEach(SandboxChannel::close);
        if (m == null) return;
        for (String sessionId : fork.sessions.values()) {
            try {
                m.sessionManager().disconnect(sessionId, DisconnectReason.DisconnectedByUser, false);
            } catch (RuntimeException ignore) {
            }
        }
        for (UUID userId : fork.seatUser.values()) {
            try {
                m.userManager().removeUser(userId);
            } catch (RuntimeException ignore) {
            }
        }
    }

    // ------------------------------------------------------------------ housekeeping

    /** keeps sandbox users alive while their sandbox is used; drops sandboxes idle for 30 minutes */
    void sweep() {
        long now = System.currentTimeMillis();
        for (Fork fork : new ArrayList<>(forks.values())) {
            if (!fork.sandbox || fork.terminal != null) continue;
            if (now - fork.lastActivity > SANDBOX_IDLE_MS) {
                logger.info("Analysis sandbox " + fork.forkId + " idle for 30 minutes: dropped");
                drop(fork, "stopped");
            } else {
                ManagerFactory m = managers;
                if (m != null) {
                    for (UUID userId : fork.seatUser.values()) {
                        m.userManager().getUser(userId).ifPresent(user -> user.updateLastActivity(null));
                    }
                }
            }
        }
    }

    /** On JVM shutdown (a deploy): every agent fork is paused (product resumes it), every sandbox dropped. */
    void shutdown() {
        for (Fork fork : new ArrayList<>(forks.values())) {
            if (fork.terminal != null) continue;
            try {
                drop(fork, fork.sandbox ? "stopped" : "paused");
            } catch (RuntimeException e) {
                logger.warn("Analysis fork " + fork.forkId + " could not be paused on shutdown: " + e);
            }
        }
    }

    private void trimFinished() {
        List<Fork> finished = new ArrayList<>();
        for (Fork fork : forks.values()) {
            if (fork.terminal != null) finished.add(fork);
        }
        if (finished.size() <= MAX_FINISHED) return;
        finished.sort(Comparator.comparingLong(f -> f.createdAt));
        for (Fork fork : finished.subList(0, finished.size() - MAX_FINISHED)) {
            forks.remove(fork.forkId, fork);
            if (fork.tableId != null) byTable.remove(fork.tableId, fork);
            if (fork.gameId != null) byGame.remove(fork.gameId, fork);
        }
    }

    private ManagerFactory requireManagers() throws ForkError {
        ManagerFactory m = managers;
        if (m == null) throw new ForkError(503, "engine_unavailable", "The engine is starting", null);
        return m;
    }

    private ManagerFactory requireManagersQuietly() {
        return managers;
    }

    private static String string(JsonObject json, String name) {
        return json != null && json.has(name) && json.get(name).isJsonPrimitive() ? json.get(name).getAsString() : null;
    }

    /** for tests: forget every fork */
    void reset() {
        forks.clear();
        byTable.clear();
        byGame.clear();
        recordings.clear();
    }
}
