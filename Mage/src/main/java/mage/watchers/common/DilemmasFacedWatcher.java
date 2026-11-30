package mage.watchers.common;

import mage.constants.WatcherScope;
import mage.game.Game;
import mage.game.events.GameEvent;
import mage.watchers.Watcher;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Star Trek: how many dilemmas each player has faced this turn (one per spell or ability whose modes they chose).
 *
 * @author Thoughtseize
 */
public class DilemmasFacedWatcher extends Watcher {

    private final Map<UUID, Integer> faced = new HashMap<>();

    public DilemmasFacedWatcher() {
        super(WatcherScope.GAME);
    }

    @Override
    public void watch(GameEvent event, Game game) {
        if (event.getType() == GameEvent.EventType.FACED_DILEMMA && event.getPlayerId() != null) {
            faced.merge(event.getPlayerId(), 1, Integer::sum);
        }
    }

    @Override
    public void reset() {
        super.reset();
        faced.clear();
    }

    public static int getCount(UUID playerId, Game game) {
        DilemmasFacedWatcher watcher = game.getState().getWatcher(DilemmasFacedWatcher.class);
        return watcher == null ? 0 : watcher.faced.getOrDefault(playerId, 0);
    }
}
