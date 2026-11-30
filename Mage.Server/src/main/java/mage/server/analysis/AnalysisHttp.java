package mage.server.analysis;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpExchange;
import org.apache.log4j.Logger;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The engine's internal analysis endpoints (docs/admin-analysis/SPEC.md 2.2, 2.3), on the health listener's loopback
 * port, for product only: like {@code /internal/tournament/table}, a request needs {@code X-Playmat-Internal: analysis}
 * and no {@code Origin}. Errors answer {@code {"error":{"code","message","seq"?}}}.
 */
public final class AnalysisHttp {

    private static final Logger logger = Logger.getLogger(AnalysisHttp.class);
    public static final String PREFIX = "/internal/analysis/";
    public static final String HEADER = "X-Playmat-Internal";
    public static final String HEADER_VALUE = "analysis";
    /** a long game's inputs: a few hundred bytes each */
    static final int MAX_BODY = 32 * 1024 * 1024;

    private AnalysisHttp() {
    }

    public static void handle(HttpExchange exchange, AnalysisForks forks) throws IOException {
        try {
            if (!HEADER_VALUE.equals(exchange.getRequestHeaders().getFirst(HEADER))
                    || exchange.getRequestHeaders().containsKey("Origin")) {
                respond(exchange, 403, error("forbidden", "Internal analysis request required"));
                return;
            }
            if (forks == null) {
                respond(exchange, 503, error("engine_unavailable", "Analysis forks are not available"));
                return;
            }
            String method = exchange.getRequestMethod();
            String[] parts = exchange.getRequestURI().getPath().substring(PREFIX.length()).split("/");
            JsonObject result;
            if (parts.length == 1 && "fork".equals(parts[0]) && "POST".equals(method)) {
                result = forks.create(body(exchange));
            } else if (parts.length == 2 && "fork".equals(parts[0]) && "GET".equals(method)) {
                result = forks.status(parts[1]);
            } else if (parts.length == 3 && "fork".equals(parts[0]) && "stop".equals(parts[2]) && "POST".equals(method)) {
                result = forks.stop(parts[1]);
            } else if (parts.length == 3 && "fork".equals(parts[0]) && "pause".equals(parts[2]) && "POST".equals(method)) {
                result = forks.pause(parts[1]);
            } else if (parts.length == 2 && "sandbox".equals(parts[0]) && "DELETE".equals(method)) {
                result = forks.deleteSandbox(parts[1]);
            } else if (parts.length == 5 && "sandbox".equals(parts[0]) && "seats".equals(parts[2])
                    && "events".equals(parts[4]) && "GET".equals(method)) {
                Map<String, String> query = query(exchange.getRequestURI().getRawQuery());
                long after = parse(query.get("after"), 0);
                long waitMs = parse(query.get("waitMs"), 0);
                result = forks.events(parts[1], decode(parts[3]), after, waitMs);
            } else if (parts.length == 5 && "sandbox".equals(parts[0]) && "seats".equals(parts[2])
                    && "rpc".equals(parts[4]) && "POST".equals(method)) {
                result = forks.rpc(parts[1], decode(parts[3]), body(exchange));
            } else {
                respond(exchange, 404, error("not_found", "Unknown analysis endpoint"));
                return;
            }
            respond(exchange, 200, result.toString());
        } catch (AnalysisForks.ForkError e) {
            JsonObject out = new JsonObject();
            out.add("error", e.toJson());
            respond(exchange, e.status, out.toString());
        } catch (BodyTooLarge e) {
            respond(exchange, 413, error("too_large", "Request too large"));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            respond(exchange, 503, error("interrupted", "The engine is stopping"));
        } catch (RuntimeException e) {
            logger.warn("Analysis endpoint " + exchange.getRequestURI().getPath() + " failed: " + e);
            respond(exchange, 400, error("invalid_request", "Invalid analysis request: " + e.getMessage()));
        } finally {
            exchange.close();
        }
    }

    private static final class BodyTooLarge extends RuntimeException {
    }

    private static JsonObject body(HttpExchange exchange) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] chunk = new byte[64 * 1024];
        int count;
        while ((count = exchange.getRequestBody().read(chunk)) != -1) {
            if (bytes.size() + count > MAX_BODY) {
                throw new BodyTooLarge();
            }
            bytes.write(chunk, 0, count);
        }
        String text = bytes.toString("UTF-8");
        return text.trim().isEmpty() ? new JsonObject() : JsonParser.parseString(text).getAsJsonObject();
    }

    private static long parse(String value, long fallback) {
        try {
            return value == null || value.isEmpty() ? fallback : Long.parseLong(value);
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private static Map<String, String> query(String raw) {
        Map<String, String> values = new LinkedHashMap<>();
        if (raw == null || raw.isEmpty()) return values;
        for (String pair : raw.split("&")) {
            int eq = pair.indexOf('=');
            values.putIfAbsent(decode(eq < 0 ? pair : pair.substring(0, eq)), eq < 0 ? "" : decode(pair.substring(eq + 1)));
        }
        return values;
    }

    private static String decode(String text) {
        try {
            return URLDecoder.decode(text, "UTF-8");
        } catch (Exception e) {
            return text;
        }
    }

    static String error(String code, String message) {
        JsonObject error = new JsonObject();
        error.addProperty("code", code);
        error.addProperty("message", message);
        JsonObject out = new JsonObject();
        out.add("error", error);
        return out.toString();
    }

    private static void respond(HttpExchange exchange, int status, String json) throws IOException {
        byte[] body = json.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, body.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(body);
        }
    }
}
