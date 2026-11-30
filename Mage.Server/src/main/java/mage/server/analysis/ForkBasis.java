package mage.server.analysis;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import mage.cards.decks.DeckCardInfo;
import mage.cards.decks.DeckCardLists;
import mage.constants.MultiplayerAttackOption;
import mage.constants.RangeOfInfluence;
import mage.constants.SkillLevel;
import mage.game.Game;
import mage.game.GameOptions;
import mage.game.match.Match;
import mage.game.match.MatchOptions;
import mage.game.match.MatchPlayer;
import mage.game.mulligan.MulliganType;
import mage.game.trace.StateFingerprint;
import mage.players.Player;
import mage.players.PlayerType;
import mage.players.net.UserData;
import mage.server.websocket.rpc.JsonCodec;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/**
 * A forkable game's basis (docs/admin-analysis/SPEC.md 2.1): everything a new game needs to deal the same cards in the
 * same seats, so that replaying the game's inputs gives back the same game. Product treats it as opaque, except
 * {@code seats[]} ({@code seatKey}, {@code playerId}, {@code name}), {@code gameNumber} and {@code unsupported}.
 */
public final class ForkBasis {

    public static final int VERSION = 1;

    /** fork error codes (docs/admin-analysis/SPEC.md 1) */
    public static final String LEGACY = "fork_unavailable_legacy";
    public static final String AI_SEAT = "fork_unsupported_ai_seat";
    public static final String ROLLBACK = "fork_unsupported_rollback";
    public static final String MULTIPLAYER = "fork_unsupported_multiplayer";
    public static final String START = "fork_unsupported_start";
    public static final String DIVERGED = "fork_diverged";

    private ForkBasis() {
    }

    /** a seat's key: its engine name, trimmed and lower case (as product's {@code game_players.engine_key}) */
    public static String seatKey(String name) {
        return name == null ? "" : name.trim().toLowerCase(Locale.ROOT);
    }

    /** One recorded seat, in the source game's seating order. */
    public static final class Seat {
        public final String seatKey;
        public final String playerId;
        public final String name;
        public final DeckCardLists deck;
        /** the player's settings at the start (they decide which questions it is asked); null when unknown */
        public final JsonObject userData;

        Seat(String seatKey, String playerId, String name, DeckCardLists deck, JsonObject userData) {
            this.seatKey = seatKey;
            this.playerId = playerId;
            this.name = name;
            this.deck = deck;
            this.userData = userData;
        }

        /** a copy of the recorded settings, or the default ones */
        public UserData userData() {
            UserData data = UserData.getDefaultUserDataView();
            if (userData != null) {
                data.update(JsonCodec.GSON.fromJson(userData, UserData.class));
            }
            return data;
        }
    }

    /**
     * Why a game with at least one human seat can't be forked, or null when it can: no computer seats, two seats, a
     * normal start from opening hands played by Java.
     */
    public static String unsupported(Game game, GameOptions options) {
        if (game.getPlayers().values().stream().anyMatch(p -> !p.isHuman())) {
            return AI_SEAT;
        }
        if (game.getPlayers().size() != 2) {
            return MULTIPLAYER;
        }
        if (options.setup != null || options.resumeFrom != null || options.hostedLine != null || options.decisions != null) {
            return START;
        }
        return null;
    }

    /** the record of a game that can't be forked: which seats, and why */
    public static JsonObject unsupportedBasis(Game game, Match match, String reason) {
        JsonObject basis = header(game, match);
        basis.addProperty("unsupported", reason);
        JsonArray seats = new JsonArray();
        for (UUID playerId : StateFingerprint.seats(game)) {
            Player player = game.getPlayer(playerId);
            JsonObject seat = new JsonObject();
            seat.addProperty("seatKey", seatKey(player.getName()));
            seat.addProperty("playerId", playerId.toString());
            seat.addProperty("name", player.getName());
            seat.addProperty("human", player.isHuman());
            seats.add(seat);
        }
        basis.add("seats", seats);
        return basis;
    }

    private static JsonObject header(Game game, Match match) {
        JsonObject basis = new JsonObject();
        basis.addProperty("version", VERSION);
        JsonObject engine = new JsonObject();
        engine.addProperty("stateFingerprint", StateFingerprint.VERSION);
        engine.addProperty("commit", mage.server.Health.commit());
        basis.add("engine", engine);
        basis.addProperty("sourceGameId", game.getId().toString());
        basis.addProperty("matchId", match.getId().toString());
        basis.addProperty("gameNumber", Math.max(1, match.getNumGames()));
        return basis;
    }

    /**
     * The basis of a forkable game about to start: seed, seats in order with their decks and settings, who chooses
     * to play first, the match's rules. Call once the game's players are seated (after {@code match.startGame()}).
     */
    public static JsonObject build(Game game, Match match, long seed, UUID chooser) {
        JsonObject basis = header(game, match);
        // a JSON number would lose a 64-bit seed's low bits in JavaScript
        basis.addProperty("seed", Long.toString(seed));
        List<UUID> order = StateFingerprint.seats(game);
        int chooserSeat = chooser == null ? -1 : order.indexOf(chooser);
        if (chooserSeat >= 0) {
            basis.addProperty("chooserSeat", chooserSeat);
        } else {
            basis.add("chooserSeat", com.google.gson.JsonNull.INSTANCE);
        }
        JsonArray seats = new JsonArray();
        for (UUID playerId : order) {
            Player player = game.getPlayer(playerId);
            MatchPlayer matchPlayer = match.getPlayer(playerId);
            JsonObject seat = new JsonObject();
            seat.addProperty("seatKey", seatKey(player.getName()));
            seat.addProperty("playerId", playerId.toString());
            seat.addProperty("name", player.getName());
            seat.addProperty("wins", matchPlayer == null ? 0 : matchPlayer.getWins());
            // the deck as the game loads it: one entry per card, in the library's order before the shuffle
            seat.add("deck", JsonCodec.GSON.toJsonTree(matchPlayer.getDeck().prepareCardsOnlyDeck()));
            seat.add("userData", JsonCodec.GSON.toJsonTree(player.getUserData()));
            seats.add(seat);
        }
        basis.add("seats", seats);
        MatchOptions options = match.getOptions();
        JsonObject rules = new JsonObject();
        rules.addProperty("gameType", options.getGameType());
        rules.addProperty("deckType", options.getDeckType());
        rules.addProperty("attackOption", options.getAttackOption().name());
        rules.addProperty("range", options.getRange().name());
        rules.addProperty("winsNeeded", options.getWinsNeeded());
        rules.addProperty("freeMulligans", options.getFreeMulligans());
        rules.addProperty("mulliganType", options.getMulliganType().name());
        rules.addProperty("customStartLifeEnabled", options.isCustomStartLifeEnabled());
        rules.addProperty("customStartLife", options.getCustomStartLife());
        rules.addProperty("customStartHandSizeEnabled", options.isCustomStartHandSizeEnabled());
        rules.addProperty("customStartHandSize", options.getCustomStartHandSize());
        rules.addProperty("limited", options.isLimited());
        rules.addProperty("planeChase", options.isPlaneChase());
        rules.add("perPlayerEmblemCards", JsonCodec.GSON.toJsonTree(new ArrayList<>(options.getPerPlayerEmblemCards())));
        rules.add("globalEmblemCards", JsonCodec.GSON.toJsonTree(new ArrayList<>(options.getGlobalEmblemCards())));
        basis.add("match", rules);
        return basis;
    }

    /** the basis's seats, in seating order; throws when it isn't a forkable game's basis */
    public static List<Seat> seats(JsonObject basis) {
        List<Seat> out = new ArrayList<>();
        for (JsonElement element : basis.getAsJsonArray("seats")) {
            JsonObject seat = element.getAsJsonObject();
            DeckCardLists deck = JsonCodec.GSON.fromJson(seat.get("deck"), DeckCardLists.class);
            if (deck == null || deck.getCards().isEmpty()) {
                throw new IllegalArgumentException("a seat has no deck");
            }
            out.add(new Seat(seat.get("seatKey").getAsString(), seat.get("playerId").getAsString(),
                    seat.get("name").getAsString(), deck,
                    seat.has("userData") && seat.get("userData").isJsonObject() ? seat.getAsJsonObject("userData") : null));
        }
        if (out.size() != 2) {
            throw new IllegalArgumentException("a fork needs two seats");
        }
        return out;
    }

    public static long seed(JsonObject basis) {
        return Long.parseLong(basis.get("seed").getAsString());
    }

    /** the chooser's seat, or -1 when the game drew one */
    public static int chooserSeat(JsonObject basis) {
        JsonElement seat = basis.get("chooserSeat");
        return seat == null || seat.isJsonNull() ? -1 : seat.getAsInt();
    }

    /**
     * The fork's match: the source match's rules for one game, private and unrated (no spectators, no rollbacks, no
     * clocks, no rating or quit limits).
     */
    public static MatchOptions matchOptions(JsonObject basis, String name, String password) {
        JsonObject rules = basis.getAsJsonObject("match");
        MatchOptions options = new MatchOptions(name, rules.get("gameType").getAsString(), false);
        options.setDeckType(rules.get("deckType").getAsString());
        options.setAttackOption(MultiplayerAttackOption.valueOf(rules.get("attackOption").getAsString()));
        options.setRange(RangeOfInfluence.valueOf(rules.get("range").getAsString()));
        options.setWinsNeeded(1);
        options.setFreeMulligans(rules.get("freeMulligans").getAsInt());
        options.setMullgianType(MulliganType.valueOf(rules.get("mulliganType").getAsString()));
        options.setCustomStartLifeEnabled(rules.get("customStartLifeEnabled").getAsBoolean());
        options.setCustomStartLife(rules.get("customStartLife").getAsInt());
        options.setCustomStartHandSizeEnabled(rules.get("customStartHandSizeEnabled").getAsBoolean());
        options.setCustomStartHandSize(rules.get("customStartHandSize").getAsInt());
        options.setLimited(rules.get("limited").getAsBoolean());
        options.setPlaneChase(rules.get("planeChase").getAsBoolean());
        options.setPerPlayerEmblemCards(cards(rules.get("perPlayerEmblemCards")));
        options.setGlobalEmblemCards(cards(rules.get("globalEmblemCards")));
        options.setSkillLevel(SkillLevel.CASUAL);
        options.setRated(false);
        options.setSpectatorsAllowed(false);
        options.setRollbackTurnsAllowed(false);
        options.setQuitRatio(100);
        options.setMinimumRating(0);
        options.setEdhPowerLevel(0);
        options.setPassword(password);
        options.getPlayerTypes().add(PlayerType.HUMAN);
        options.getPlayerTypes().add(PlayerType.HUMAN);
        return options;
    }

    private static List<DeckCardInfo> cards(JsonElement json) {
        List<DeckCardInfo> out = new ArrayList<>();
        if (json != null && json.isJsonArray()) {
            for (JsonElement card : json.getAsJsonArray()) {
                out.add(JsonCodec.GSON.fromJson(card, DeckCardInfo.class));
            }
        }
        return out;
    }
}
