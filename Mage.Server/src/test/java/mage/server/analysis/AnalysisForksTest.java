package mage.server.analysis;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;
import mage.cards.decks.DeckCardInfo;
import mage.cards.decks.DeckCardLists;
import mage.interfaces.callback.ClientCallback;
import mage.interfaces.callback.ClientCallbackMethod;
import mage.server.websocket.rpc.JsonCodec;
import org.junit.jupiter.api.Test;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;

/**
 * Admin analysis forks on the engine side (docs/admin-analysis/SPEC.md 2): which requests are refused and with which
 * code, the internal endpoint's protection, and a sandbox seat's message buffer.
 */
class AnalysisForksTest {

    static JsonObject basis() {
        JsonObject basis = new JsonObject();
        basis.addProperty("version", ForkBasis.VERSION);
        basis.addProperty("seed", "-8070450532247928832");
        basis.addProperty("gameNumber", 2);
        JsonArray seats = new JsonArray();
        for (String name : new String[]{"Ana", "Bo"}) {
            JsonObject seat = new JsonObject();
            seat.addProperty("seatKey", ForkBasis.seatKey(name));
            seat.addProperty("playerId", UUID.randomUUID().toString());
            seat.addProperty("name", name);
            DeckCardLists deck = new DeckCardLists();
            deck.getCards().add(new DeckCardInfo("Mountain", "1", "M20"));
            seat.add("deck", JsonCodec.GSON.toJsonTree(deck));
            seats.add(seat);
        }
        basis.add("seats", seats);
        JsonObject rules = new JsonObject();
        rules.addProperty("gameType", "Two Player Duel");
        rules.addProperty("deckType", "Constructed - Pioneer");
        rules.addProperty("attackOption", "LEFT");
        rules.addProperty("range", "ALL");
        rules.addProperty("winsNeeded", 2);
        rules.addProperty("freeMulligans", 0);
        rules.addProperty("mulliganType", "GAME_DEFAULT");
        rules.addProperty("customStartLifeEnabled", false);
        rules.addProperty("customStartLife", 20);
        rules.addProperty("customStartHandSizeEnabled", false);
        rules.addProperty("customStartHandSize", 7);
        rules.addProperty("limited", false);
        rules.addProperty("planeChase", false);
        rules.add("perPlayerEmblemCards", new JsonArray());
        rules.add("globalEmblemCards", new JsonArray());
        basis.add("match", rules);
        return basis;
    }

    static JsonObject input(int seq, String json) {
        JsonObject record = new JsonObject();
        record.addProperty("kind", "input");
        record.addProperty("seq", seq);
        record.addProperty("seat", "ana");
        record.add("input", JsonParser.parseString(json));
        record.addProperty("trace", "0123456789abcdef");
        record.addProperty("replayed", false);
        return record;
    }

    static JsonObject request(JsonObject basis, JsonObject... inputs) {
        JsonObject request = new JsonObject();
        request.addProperty("forkId", "f-" + UUID.randomUUID());
        request.addProperty("mode", "agent");
        request.addProperty("segment", 0);
        if (basis != null) request.add("basis", basis);
        JsonArray list = new JsonArray();
        for (JsonObject input : inputs) list.add(input);
        request.add("inputs", list);
        return request;
    }

    private static AnalysisForks.ForkError refused(JsonObject request) {
        return assertThrows(AnalysisForks.ForkError.class, () -> new AnalysisForks().create(request));
    }

    @Test
    void gamesWithoutABasisAreLegacy() {
        AnalysisForks.ForkError error = refused(request(null));
        assertThat(error.status).isEqualTo(422);
        assertThat(error.code).isEqualTo("fork_unavailable_legacy");
        JsonObject unknown = basis();
        unknown.remove("seed");
        assertThat(refused(request(unknown)).code).isEqualTo("fork_unavailable_legacy");
    }

    @Test
    void gamesWithAComputerSeatAreRefusedByTheirBasis() {
        JsonObject basis = new JsonObject();
        basis.addProperty("version", ForkBasis.VERSION);
        basis.addProperty("unsupported", ForkBasis.AI_SEAT);
        AnalysisForks.ForkError error = refused(request(basis));
        assertThat(error.status).isEqualTo(422);
        assertThat(error.code).isEqualTo("fork_unsupported_ai_seat");
    }

    @Test
    void aCursorAfterATurnRollbackIsRefusedWithItsInput() {
        AnalysisForks.ForkError error = refused(request(basis(),
                input(0, "{\"seat\":0,\"bool\":true}"),
                input(1, "{\"seat\":-1,\"action\":\"ROLLBACK\"}"),
                input(2, "{\"seat\":1,\"bool\":false}")));
        assertThat(error.status).isEqualTo(422);
        assertThat(error.code).isEqualTo("fork_unsupported_rollback");
        assertThat(error.seq).isEqualTo(1);
    }

    @Test
    void inputsMustBeTheWholePrefixInOrder() {
        AnalysisForks.ForkError error = refused(request(basis(), input(0, "{\"seat\":0}"), input(2, "{\"seat\":1}")));
        assertThat(error.status).isEqualTo(400);
        assertThat(error.seq).isEqualTo(1);
        JsonObject wrongSeats = request(basis(), input(0, "{\"seat\":0}"));
        JsonArray seats = new JsonArray();
        JsonObject seat = new JsonObject();
        seat.addProperty("seatKey", "someone-else");
        seats.add(seat);
        wrongSeats.add("seats", seats);
        assertThat(refused(wrongSeats).status).isEqualTo(400);
    }

    @Test
    void aValidRequestOnlyWaitsForTheEngine() {
        // everything checks out: only the managers (a running engine) are missing here
        AnalysisForks.ForkError error = refused(request(basis(), input(0, "{\"seat\":0,\"target\":\"H0.3\"}")));
        assertThat(error.code).isEqualTo("engine_unavailable");
        assertThat(ForkBasis.matchOptions(basis(), "x", "secret").getWinsNeeded()).as("a fork is one game").isEqualTo(1);
        assertThat(ForkBasis.matchOptions(basis(), "x", "secret").isRated()).isFalse();
        assertThat(ForkBasis.matchOptions(basis(), "x", "secret").isSpectatorsAllowed()).isFalse();
        assertThat(ForkBasis.matchOptions(basis(), "x", "secret").isRollbackTurnsAllowed()).isFalse();
        assertThat(ForkBasis.seed(basis())).isEqualTo(-8070450532247928832L);
    }

    @Test
    void theEndpointIsForProductOnly() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        AnalysisForks forks = new AnalysisForks();
        server.createContext(AnalysisHttp.PREFIX, exchange -> AnalysisHttp.handle(exchange, forks));
        server.start();
        try {
            String base = "http://127.0.0.1:" + server.getAddress().getPort() + AnalysisHttp.PREFIX;
            assertThat(call("POST", base + "fork", "{}", null, false).status).isEqualTo(403);
            assertThat(rawStatusWithOrigin(server.getAddress().getPort())).as("a browser").isEqualTo(403);
            Response legacy = call("POST", base + "fork", "{\"forkId\":\"a\",\"mode\":\"agent\"}", AnalysisHttp.HEADER_VALUE, false);
            assertThat(legacy.status).isEqualTo(422);
            assertThat(legacy.json.getAsJsonObject("error").get("code").getAsString()).isEqualTo("fork_unavailable_legacy");
            Response missing = call("GET", base + "fork/none", null, AnalysisHttp.HEADER_VALUE, false);
            assertThat(missing.status).isEqualTo(404);
            assertThat(missing.json.getAsJsonObject("error").get("code").getAsString()).isEqualTo("fork_not_found");
            assertThat(call("GET", base + "sandbox/none/seats/ana/events?after=0&waitMs=0", null,
                    AnalysisHttp.HEADER_VALUE, false).status).isEqualTo(404);
        } finally {
            server.stop(0);
        }
    }

    /** HttpURLConnection won't send Origin: a browser's request, by hand */
    private static int rawStatusWithOrigin(int port) throws Exception {
        try (java.net.Socket socket = new java.net.Socket(InetAddress.getLoopbackAddress(), port)) {
            String body = "{}";
            String request = "POST " + AnalysisHttp.PREFIX + "fork HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                    + AnalysisHttp.HEADER + ": " + AnalysisHttp.HEADER_VALUE + "\r\nOrigin: https://example.test\r\n"
                    + "Content-Type: application/json\r\nContent-Length: " + body.length() + "\r\nConnection: close\r\n\r\n" + body;
            socket.getOutputStream().write(request.getBytes(StandardCharsets.US_ASCII));
            java.io.BufferedReader in = new java.io.BufferedReader(new java.io.InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
            return Integer.parseInt(in.readLine().split(" ")[1]);
        }
    }

    static final class Response {
        int status;
        JsonObject json;
    }

    private static Response call(String method, String url, String body, String header, boolean origin) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setRequestMethod(method);
        if (header != null) connection.setRequestProperty(AnalysisHttp.HEADER, header);
        if (origin) connection.setRequestProperty("Origin", "https://example.test");
        if (body != null) {
            connection.setDoOutput(true);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body.getBytes(StandardCharsets.UTF_8));
            }
        }
        Response response = new Response();
        response.status = connection.getResponseCode();
        InputStream in = response.status < 400 ? connection.getInputStream() : connection.getErrorStream();
        java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
        byte[] chunk = new byte[4096];
        int count;
        while ((count = in.read(chunk)) != -1) bytes.write(chunk, 0, count);
        response.json = JsonParser.parseString(new String(bytes.toByteArray(), StandardCharsets.UTF_8)).getAsJsonObject();
        return response;
    }

    @Test
    void aSandboxSeatGetsWebSocketMessagesByLongPoll() throws Exception {
        SandboxChannel channel = new SandboxChannel();
        UUID gameId = UUID.randomUUID();
        channel.send(new ClientCallback(ClientCallbackMethod.GAME_UPDATE, gameId, Collections.singletonMap("turn", 3), false));
        channel.send(new ClientCallback(ClientCallbackMethod.GAME_GET_AMOUNT, gameId, Collections.singletonMap("message", "How many?"), false));
        JsonObject first = channel.poll(0, 0);
        JsonArray events = first.getAsJsonArray("events");
        assertThat(events.size()).isEqualTo(2);
        JsonObject update = events.get(0).getAsJsonObject();
        assertThat(update.get("seq").getAsLong()).isEqualTo(1);
        assertThat(update.get("method").getAsString()).isEqualTo("GAME_UPDATE");
        assertThat(update.get("objectId").getAsString()).isEqualTo(gameId.toString());
        assertThat(update.getAsJsonObject("data").get("turn").getAsInt()).isEqualTo(3);
        assertThat(events.get(1).getAsJsonObject().get("method").getAsString()).isEqualTo("GAME_GET_AMOUNT");
        assertThat(first.get("next").getAsLong()).isEqualTo(2);

        long started = System.currentTimeMillis();
        JsonObject idle = channel.poll(2, 150);
        assertThat(idle.getAsJsonArray("events").size()).isZero();
        assertThat(idle.get("next").getAsLong()).isEqualTo(2);
        assertThat(System.currentTimeMillis() - started).as("it waited").isGreaterThanOrEqualTo(100);

        // a resync gets the open question again, after the rest
        assertThat(channel.resendQuestion()).isTrue();
        JsonObject again = channel.poll(2, 0);
        assertThat(again.getAsJsonArray("events").get(0).getAsJsonObject().get("method").getAsString()).isEqualTo("GAME_GET_AMOUNT");
        assertThat(again.getAsJsonArray("events").get(0).getAsJsonObject().get("seq").getAsLong()).isEqualTo(3);
        channel.answered();
        assertThat(channel.resendQuestion()).isFalse();

        // a client too far behind is told so
        for (int i = 0; i < SandboxChannel.MAX_EVENTS + 5; i++) {
            channel.send(new ClientCallback(ClientCallbackMethod.GAME_UPDATE, gameId, Collections.singletonMap("i", i), false));
        }
        JsonObject behind = channel.poll(3, 0);
        assertThat(behind.has("gap")).isTrue();
        assertThat(behind.getAsJsonArray("events").size()).isEqualTo(SandboxChannel.MAX_EVENTS);
        channel.close();
        assertThat(channel.poll(behind.get("next").getAsLong(), 5000).get("closed").getAsBoolean()).isTrue();
    }

    @Test
    void sandboxSeatsMayNotConcedeOrRollBack() {
        assertThat(AnalysisForks.sandboxAction(mage.constants.PlayerAction.CONCEDE)).isFalse();
        assertThat(AnalysisForks.sandboxAction(mage.constants.PlayerAction.ROLLBACK_TURNS)).isFalse();
        assertThat(AnalysisForks.sandboxAction(mage.constants.PlayerAction.PASS_PRIORITY_UNTIL_NEXT_TURN)).isTrue();
        assertThat(AnalysisForks.sandboxAction(mage.constants.PlayerAction.UNDO)).isTrue();
    }
}
