CREATE TABLE IF NOT EXISTS bot_local_tournaments (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES accounts(id),
  local_id uuid NOT NULL,
  name text NOT NULL,
  matches_per_pair integer NOT NULL CONSTRAINT bot_local_tournaments_matches_per_pair_range
    CHECK (matches_per_pair BETWEEN 1 AND 120),
  round_count smallint NOT NULL DEFAULT 3 CHECK (round_count BETWEEN 1 AND 9),
  engine_revision text NOT NULL,
  content_digest text NOT NULL CHECK (length(content_digest)=64),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(owner_id,local_id)
);
CREATE INDEX IF NOT EXISTS bot_local_published ON bot_local_tournaments(published_at DESC);
ALTER TABLE bot_local_tournaments ADD COLUMN IF NOT EXISTS round_count smallint NOT NULL DEFAULT 3
  CHECK (round_count BETWEEN 1 AND 9);

CREATE TABLE IF NOT EXISTS bot_local_entries (
  tournament_id uuid NOT NULL REFERENCES bot_local_tournaments(id),
  bot_id uuid NOT NULL REFERENCES ruleset_bots(id),
  seat smallint NOT NULL CONSTRAINT bot_local_entries_seat_range CHECK (seat BETWEEN 1 AND 16),
  PRIMARY KEY(tournament_id,bot_id), UNIQUE(tournament_id,seat)
);

DO $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(current_schema()),hashtext('bot-local-import-limits'));
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='bot_local_tournaments'::regclass
      AND conname='bot_local_tournaments_matches_per_pair_range') THEN
    ALTER TABLE bot_local_tournaments DROP CONSTRAINT IF EXISTS bot_local_tournaments_matches_per_pair_check;
    ALTER TABLE bot_local_tournaments ADD CONSTRAINT bot_local_tournaments_matches_per_pair_range
      CHECK (matches_per_pair BETWEEN 1 AND 120);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='bot_local_entries'::regclass
      AND conname='bot_local_entries_seat_range') THEN
    ALTER TABLE bot_local_entries DROP CONSTRAINT IF EXISTS bot_local_entries_seat_check;
    ALTER TABLE bot_local_entries ADD CONSTRAINT bot_local_entries_seat_range CHECK (seat BETWEEN 1 AND 16);
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS bot_local_series (
  tournament_id uuid NOT NULL REFERENCES bot_local_tournaments(id),
  id uuid NOT NULL,
  round_number smallint NOT NULL CONSTRAINT bot_local_series_round_range CHECK (round_number BETWEEN 1 AND 9),
  bot_a uuid NOT NULL,
  bot_b uuid NOT NULL CHECK (bot_a <> bot_b),
  match_number integer NOT NULL CHECK (match_number > 0),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  winner smallint NOT NULL CHECK (winner IN (0,1)),
  PRIMARY KEY(tournament_id,id), UNIQUE(tournament_id,round_number,ordinal),
  FOREIGN KEY(tournament_id,bot_a) REFERENCES bot_local_entries(tournament_id,bot_id),
  FOREIGN KEY(tournament_id,bot_b) REFERENCES bot_local_entries(tournament_id,bot_id)
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='bot_local_series'::regclass
      AND conname='bot_local_series_round_range') THEN
    ALTER TABLE bot_local_series DROP CONSTRAINT IF EXISTS bot_local_series_round_number_check;
    ALTER TABLE bot_local_series ADD CONSTRAINT bot_local_series_round_range CHECK (round_number BETWEEN 1 AND 9);
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS bot_local_round_engines (
  tournament_id uuid NOT NULL REFERENCES bot_local_tournaments(id),
  round_number smallint NOT NULL CHECK (round_number BETWEEN 1 AND 9),
  engine_revision text NOT NULL,
  PRIMARY KEY(tournament_id,round_number)
);

CREATE TABLE IF NOT EXISTS bot_local_round_versions (
  tournament_id uuid NOT NULL,
  round_number smallint NOT NULL CHECK (round_number BETWEEN 1 AND 9),
  bot_id uuid NOT NULL,
  version_id uuid NOT NULL,
  PRIMARY KEY(tournament_id,round_number,bot_id),
  FOREIGN KEY(tournament_id,bot_id) REFERENCES bot_local_entries(tournament_id,bot_id),
  FOREIGN KEY(bot_id,version_id) REFERENCES ruleset_bot_versions(bot_id,id)
);

CREATE TABLE IF NOT EXISTS bot_local_card_winrates (
  tournament_id uuid NOT NULL,
  round_number smallint NOT NULL CHECK (round_number BETWEEN 1 AND 9),
  bot_id uuid NOT NULL,
  opponent_bot_id uuid NOT NULL CHECK (opponent_bot_id<>bot_id),
  card_name text NOT NULL,
  with_wins integer NOT NULL,
  with_losses integer NOT NULL,
  with_draws integer NOT NULL,
  without_wins integer NOT NULL,
  without_losses integer NOT NULL,
  without_draws integer NOT NULL,
  unknown_wins integer NOT NULL,
  unknown_losses integer NOT NULL,
  unknown_draws integer NOT NULL,
  CHECK (LEAST(with_wins,with_losses,with_draws,without_wins,without_losses,without_draws,
    unknown_wins,unknown_losses,unknown_draws)>=0),
  PRIMARY KEY(tournament_id,round_number,bot_id,opponent_bot_id,card_name),
  FOREIGN KEY(tournament_id,bot_id) REFERENCES bot_local_entries(tournament_id,bot_id),
  FOREIGN KEY(tournament_id,opponent_bot_id) REFERENCES bot_local_entries(tournament_id,bot_id)
);

CREATE TABLE IF NOT EXISTS bot_local_games (
  tournament_id uuid NOT NULL,
  series_id uuid NOT NULL,
  number smallint NOT NULL CHECK (number BETWEEN 1 AND 12),
  winner smallint CHECK (winner IN (0,1)),
  turns integer NOT NULL CHECK (turns >= 0),
  start_seat smallint NOT NULL CHECK (start_seat IN (0,1)),
  PRIMARY KEY(tournament_id,series_id,number),
  FOREIGN KEY(tournament_id,series_id) REFERENCES bot_local_series(tournament_id,id)
);

CREATE TABLE IF NOT EXISTS bot_local_replays (
  tournament_id uuid NOT NULL,
  series_id uuid NOT NULL,
  game_number smallint NOT NULL,
  object_key text NOT NULL UNIQUE,
  content_digest text NOT NULL CHECK (length(content_digest)=64),
  frame_count integer NOT NULL CHECK (frame_count > 0),
  decision_count integer NOT NULL CHECK (decision_count >= 0 AND decision_count <= frame_count),
  base_policy text NOT NULL,
  encoding text NOT NULL DEFAULT 'gzip' CHECK (encoding IN ('gzip','zstd')),
  PRIMARY KEY(tournament_id,series_id,game_number),
  FOREIGN KEY(tournament_id,series_id,game_number) REFERENCES bot_local_games(tournament_id,series_id,number)
);
ALTER TABLE bot_local_replays ADD COLUMN IF NOT EXISTS encoding text NOT NULL DEFAULT 'gzip'
  CHECK (encoding IN ('gzip','zstd'));

CREATE TABLE IF NOT EXISTS bot_local_replay_pages (
  tournament_id uuid NOT NULL,
  series_id uuid NOT NULL,
  game_number smallint NOT NULL,
  page_number integer NOT NULL CHECK (page_number >= 0),
  byte_offset integer NOT NULL CHECK (byte_offset >= 0),
  bytes integer NOT NULL CHECK (bytes > 0),
  raw_bytes integer NOT NULL CHECK (raw_bytes > 0),
  sha256 text NOT NULL CHECK (length(sha256)=64),
  first_cursor integer NOT NULL CHECK (first_cursor >= 0),
  frame_count integer NOT NULL CHECK (frame_count > 0),
  PRIMARY KEY(tournament_id,series_id,game_number,page_number),
  FOREIGN KEY(tournament_id,series_id,game_number) REFERENCES bot_local_replays(tournament_id,series_id,game_number)
);
