CREATE TABLE IF NOT EXISTS bot_local_tournaments (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES accounts(id),
  local_id uuid NOT NULL,
  name text NOT NULL,
  matches_per_pair integer NOT NULL CHECK (matches_per_pair BETWEEN 1 AND 100),
  engine_revision text NOT NULL,
  content_digest text NOT NULL CHECK (length(content_digest)=64),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(owner_id,local_id)
);
CREATE INDEX IF NOT EXISTS bot_local_published ON bot_local_tournaments(published_at DESC);

CREATE TABLE IF NOT EXISTS bot_local_entries (
  tournament_id uuid NOT NULL REFERENCES bot_local_tournaments(id),
  bot_id uuid NOT NULL REFERENCES ruleset_bots(id),
  seat smallint NOT NULL CHECK (seat BETWEEN 1 AND 8),
  PRIMARY KEY(tournament_id,bot_id), UNIQUE(tournament_id,seat)
);

CREATE TABLE IF NOT EXISTS bot_local_series (
  tournament_id uuid NOT NULL REFERENCES bot_local_tournaments(id),
  id uuid NOT NULL,
  round_number smallint NOT NULL CHECK (round_number BETWEEN 1 AND 3),
  bot_a uuid NOT NULL,
  bot_b uuid NOT NULL CHECK (bot_a <> bot_b),
  match_number integer NOT NULL CHECK (match_number > 0),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  winner smallint NOT NULL CHECK (winner IN (0,1)),
  PRIMARY KEY(tournament_id,id), UNIQUE(tournament_id,round_number,ordinal),
  FOREIGN KEY(tournament_id,bot_a) REFERENCES bot_local_entries(tournament_id,bot_id),
  FOREIGN KEY(tournament_id,bot_b) REFERENCES bot_local_entries(tournament_id,bot_id)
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
  PRIMARY KEY(tournament_id,series_id,game_number),
  FOREIGN KEY(tournament_id,series_id,game_number) REFERENCES bot_local_games(tournament_id,series_id,number)
);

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
