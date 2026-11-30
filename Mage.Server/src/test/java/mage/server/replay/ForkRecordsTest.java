package mage.server.replay;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import java.util.zip.GZIPOutputStream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Admin analysis records in a replay (docs/admin-analysis/SPEC.md 2.1): the fork basis and the inputs are protected,
 * so a page of the replay never serves them, and a fork's own recording isn't in the shared replay list.
 */
class ForkRecordsTest {

    @TempDir
    Path dir;

    private String[] lines() {
        JsonObject basis = new JsonObject();
        basis.addProperty("kind", "fork-basis");
        basis.addProperty("version", 1);
        basis.addProperty("t", 0);
        JsonObject inner = new JsonObject();
        inner.addProperty("seed", "12345");
        basis.add("basis", inner);
        JsonObject input = new JsonObject();
        input.addProperty("kind", "input");
        input.addProperty("seq", 0);
        input.addProperty("seat", "ana");
        input.addProperty("t", 5);
        JsonObject decision = new JsonObject();
        decision.addProperty("seat", 0);
        decision.addProperty("target", "H0.3");
        input.add("input", decision);
        input.addProperty("trace", "0123456789abcdef");
        input.addProperty("replayed", false);
        JsonObject live = new JsonObject();
        live.addProperty("kind", "fork-live");
        live.addProperty("t", 6);
        live.addProperty("seq", 1);
        return new String[]{
                basis.toString(),
                "{\"view\":{\"turn\":1},\"hands\":{\"Ana\":{}},\"t\":1}",
                input.toString(),
                "{\"t\":2,\"log\":{\"message\":\"Ana plays Mountain\"}}",
                live.toString(),
                "{\"view\":{\"turn\":2},\"hands\":{},\"t\":7}",
        };
    }

    private ReplayInfo record(ReplayStore store, boolean fork) throws Exception {
        ReplayInfo info = new ReplayInfo();
        info.gameId = UUID.randomUUID().toString();
        info.startedAt = System.currentTimeMillis();
        if (fork) {
            info.analysisFork = new ReplayInfo.AnalysisFork();
            info.analysisFork.forkId = "fork-1";
            info.analysisFork.status = "paused";
        }
        String[] lines = lines();
        info.events = lines.length;
        try (Writer out = new OutputStreamWriter(new GZIPOutputStream(Files.newOutputStream(store.partFile(info.gameId))),
                StandardCharsets.UTF_8)) {
            for (String line : lines) {
                out.write(line);
                out.write('\n');
            }
        }
        store.complete(info);
        return info;
    }

    @Test
    void protectedForkRecordsNeverReachAPage() throws Exception {
        ReplayStore store = new ReplayStore(new ReplaySettings(true, dir, 7, 100));
        ReplayInfo info = record(store, false);
        JsonObject page = store.page(UUID.fromString(info.gameId), 0, 100, "Ana");
        JsonArray events = page.getAsJsonArray("events");
        assertThat(page.get("total").getAsInt()).as("frames and log lines only").isEqualTo(3);
        String served = page.toString();
        assertThat(served).doesNotContain("fork-basis").doesNotContain("\"input\"").doesNotContain("fork-live")
                .doesNotContain("12345").doesNotContain("H0.3").doesNotContain("0123456789abcdef");
        assertThat(events.get(0).getAsJsonObject().has("view")).isTrue();
        assertThat(events.get(1).getAsJsonObject().has("log")).isTrue();
        assertThat(events.get(2).getAsJsonObject().has("view")).isTrue();
    }

    @Test
    void aForkRecordingIsNotInTheSharedList() throws Exception {
        ReplayStore store = new ReplayStore(new ReplaySettings(true, dir, 7, 100));
        ReplayInfo game = record(store, false);
        ReplayInfo fork = record(store, true);
        assertThat(store.list()).extracting(listed -> listed.gameId).containsExactly(game.gameId);
        // product reads the fork's info file itself, with its status
        assertThat(store.info(UUID.fromString(fork.gameId)).analysisFork.status).isEqualTo("paused");
    }
}
