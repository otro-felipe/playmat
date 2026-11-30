package mage.server;

import mage.server.analysis.AnalysisForks;
import mage.server.game.GameController;
import mage.server.game.GameManagerImpl;
import mage.server.managers.ManagerFactory;
import mage.server.managers.UserManager;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.util.Collections;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Admin analysis forks and sandboxes (docs/admin-analysis/SPEC.md 2.2) are never in /healthz's activeGames or
 * gamesRunning, which deploy drains and maintenance wait on: /healthz counts them apart, as analysisGames.
 */
class HealthAnalysisGamesTest {

    private final UUID fork = UUID.randomUUID();

    @AfterEach
    void forget() throws Exception {
        byGame().remove(fork);
    }

    @SuppressWarnings("unchecked")
    private static Map<UUID, Object> byGame() throws Exception {
        Field field = AnalysisForks.class.getDeclaredField("byGame");
        field.setAccessible(true);
        return (Map<UUID, Object>) field.get(AnalysisForks.get());
    }

    @SuppressWarnings("unchecked")
    @Test
    void forkGamesDoNotHoldUpADrain() throws Exception {
        UserManager users = (UserManager) Proxy.newProxyInstance(UserManager.class.getClassLoader(),
                new Class<?>[]{UserManager.class}, (proxy, method, args) -> Collections.emptyList());
        GameManagerImpl[] games = new GameManagerImpl[1];
        ManagerFactory managers = (ManagerFactory) Proxy.newProxyInstance(ManagerFactory.class.getClassLoader(),
                new Class<?>[]{ManagerFactory.class}, (proxy, method, args) -> {
                    if ("userManager".equals(method.getName())) return users;
                    if ("gameManager".equals(method.getName())) return games[0];
                    return null;
                });
        games[0] = new GameManagerImpl(managers);
        Field controllers = GameManagerImpl.class.getDeclaredField("gameControllers");
        controllers.setAccessible(true);
        Map<UUID, GameController> running = (Map<UUID, GameController>) controllers.get(games[0]);
        Field unsafeField = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe");
        unsafeField.setAccessible(true);
        Object unsafe = unsafeField.get(null);
        java.lang.reflect.Method allocate = unsafe.getClass().getMethod("allocateInstance", Class.class);
        UUID normal = UUID.randomUUID();
        running.put(normal, (GameController) allocate.invoke(unsafe, GameController.class));
        running.put(fork, (GameController) allocate.invoke(unsafe, GameController.class));
        // the fork registry knows the fork's game (as AnalysisForks.prepareGame registers it)
        byGame().put(fork, allocate.invoke(unsafe, Class.forName("mage.server.analysis.AnalysisForks$Fork")));

        assertThat(AnalysisForks.get().isAnalysisGame(fork)).isTrue();
        assertThat(games[0].getNumberActiveGames()).isEqualTo(1);
        Map<String, Object> health = Health.snapshot(managers);
        assertThat(health.get("activeGames")).isEqualTo(1);
        assertThat(health.get("gamesRunning")).isEqualTo(1);
        assertThat(health.get("analysisGames")).isEqualTo(1);
    }
}
