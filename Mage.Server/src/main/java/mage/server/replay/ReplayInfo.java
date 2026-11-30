package mage.server.replay;

import mage.cards.decks.DeckCardLists;

import java.util.ArrayList;
import java.util.List;

/**
 * What a replay list shows about one recorded game; also the first line of the replay file.
 */
public class ReplayInfo {

    public static class ReplayPlayer {
        public String name;
        public boolean human;
        /** Server-owned seat ID. The public replay list does not return it. */
        public String playerId;
        /** Private capture metadata. Product replay responses project only the viewer's list. */
        public DeckCardLists deck;
        public Integer mulligans;

        public ReplayPlayer() {
        }

        public ReplayPlayer(String name, boolean human) {
            this.name = name;
            this.human = human;
        }
    }

    /** A seat of an analysis fork: which recorded seat (of the source game) this game's player plays. */
    public static class ForkSeat {
        /** the source seat's normalized engine name (game_players.engine_key) */
        public String seatKey;
        /** this game's player id */
        public String playerId;
        /** this game's player name (the pilot's) */
        public String name;
    }

    /** An admin analysis fork's recording (docs/admin-analysis/SPEC.md 2.1); absent for normal games. */
    public static class AnalysisFork {
        public String forkId;
        public int segment;
        /** ended, stopped, paused or diverged */
        public String status;
        /** agent (sandboxes are never recorded) */
        public String mode;
        public List<ForkSeat> seats = new ArrayList<>();
        /** the replayed prefix's length: inputs with a lower seq were replayed, not played */
        public int prefixInputs;
        /** for diverged: the input seq where the re-run parted from the recorded game */
        public Integer divergedSeq;
    }

    public int version = 1;
    /** set for an admin analysis fork's recording only */
    public AnalysisFork analysisFork;
    /** Capability of this immutable capture. An absent value means legacy recording. */
    public Integer reviewVersion;
    public Boolean reviewIncomplete;
    public String gameId;
    public String tableId;
    public String matchId;
    public Integer gameNumber;
    public Integer winsNeeded;
    public String tableName;
    public String gameType;
    public String deckType;
    public List<ReplayPlayer> players = new ArrayList<>();
    public long startedAt;
    /** 0 while the game is being recorded */
    public long endedAt;
    /** the server's end message, such as "Player Ana is the winner" */
    public String result;
    public String winner;
    public String startPlayer;
    public int turns;
    /** recorded steps: board snapshots and log lines */
    public int events;
    /** the recording stopped early (the game outgrew the limit, or the server stopped) */
    public boolean truncated;
    /** an AI-against-AI game kept from a player's batch (matchup lab): not in the shared list, only linked from it */
    public String batchOwner;
}
