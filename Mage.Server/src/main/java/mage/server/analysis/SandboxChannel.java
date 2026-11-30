package mage.server.analysis;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import mage.interfaces.callback.ClientCallback;
import mage.interfaces.callback.ClientCallbackMethod;
import mage.server.ClientChannel;
import mage.server.websocket.WebSocketCallbackHandler;

import java.util.ArrayDeque;
import java.util.Deque;

/**
 * Where an Explorar sandbox seat's client messages go (docs/admin-analysis/SPEC.md 2.3): a buffer that product
 * long-polls over HTTP instead of a WebSocket. Each message is the same JSON a WebSocket client gets
 * ({@link WebSocketCallbackHandler#serializeTree}: {@code method}, {@code objectId}, {@code messageId}, {@code data}),
 * numbered from 1.
 */
final class SandboxChannel implements ClientChannel {

    /** the newest messages kept; a client further behind gets {@code gap} and resyncs */
    static final int MAX_EVENTS = 2000;

    private final Deque<JsonObject> events = new ArrayDeque<>();
    private long seq;
    /** the last question sent (complete), for a resync */
    private JsonObject pendingQuestion;
    private boolean closed;

    @Override
    public synchronized void send(ClientCallback callback) throws Closed {
        if (closed) {
            throw new Closed("The sandbox is closed");
        }
        callback.decompressData();
        JsonObject message = WebSocketCallbackHandler.serializeTree(callback);
        ClientCallbackMethod method = callback.getMethod();
        if (WebSocketCallbackHandler.isPrompt(method)) {
            pendingQuestion = message.deepCopy();
        } else if (method == ClientCallbackMethod.GAME_OVER || method == ClientCallbackMethod.GAME_ROLLBACK) {
            pendingQuestion = null;
        }
        add(message);
    }

    private void add(JsonObject message) {
        message.addProperty("seq", ++seq);
        events.addLast(message);
        while (events.size() > MAX_EVENTS) {
            events.removeFirst();
        }
        notifyAll();
    }

    /** the seat answered: its question isn't open any more */
    synchronized void answered() {
        pendingQuestion = null;
    }

    /** sends the open question again, at the end of the buffer (a client that resyncs); false when there is none */
    synchronized boolean resendQuestion() {
        if (pendingQuestion == null || closed) {
            return false;
        }
        add(pendingQuestion.deepCopy());
        return true;
    }

    synchronized void close() {
        closed = true;
        notifyAll();
    }

    /**
     * The messages after {@code after}, waiting up to {@code waitMs} for one.
     *
     * @return {@code {events:[{seq, method, objectId, messageId, data}], next, gap?}}; {@code gap} when messages
     * after {@code after} were dropped (the client should rejoin the game)
     */
    synchronized JsonObject poll(long after, long waitMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + Math.max(0, waitMs);
        while (!closed && seq <= after) {
            long left = deadline - System.currentTimeMillis();
            if (left <= 0) {
                break;
            }
            wait(left);
        }
        JsonObject out = new JsonObject();
        JsonArray list = new JsonArray();
        long next = after;
        boolean gap = false;
        if (!events.isEmpty() && events.peekFirst().get("seq").getAsLong() > after + 1 && after < seq) {
            gap = true;
        }
        for (JsonObject event : events) {
            long at = event.get("seq").getAsLong();
            if (at > after) {
                list.add(event);
                next = at;
            }
        }
        out.add("events", list);
        out.addProperty("next", Math.max(next, Math.min(after, seq)));
        if (gap) {
            out.addProperty("gap", true);
        }
        if (closed) {
            out.addProperty("closed", true);
        }
        return out;
    }
}
