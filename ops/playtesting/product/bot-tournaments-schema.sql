CREATE TABLE IF NOT EXISTS ruleset_bots (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id),
  name text NOT NULL,
  archetype text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS ruleset_bots_owner_name ON ruleset_bots(account_id,lower(name));

CREATE TABLE IF NOT EXISTS ruleset_bot_versions (
  id uuid PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES ruleset_bots(id),
  number integer NOT NULL CHECK (number > 0),
  sha256 text NOT NULL,
  engine_revision text NOT NULL,
  ruleset jsonb NOT NULL,
  companion text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(bot_id,number), UNIQUE(bot_id,sha256), UNIQUE(bot_id,id)
);
ALTER TABLE ruleset_bot_versions ADD COLUMN IF NOT EXISTS companion text;
CREATE TABLE IF NOT EXISTS ruleset_bot_version_cards (
  version_id uuid NOT NULL REFERENCES ruleset_bot_versions(id),
  zone text NOT NULL CHECK (zone IN ('main','sideboard')),
  card_name text NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  PRIMARY KEY(version_id,zone,card_name)
);

CREATE TABLE IF NOT EXISTS bot_sim_tournaments (
  id uuid PRIMARY KEY,
  creator_account_id uuid NOT NULL REFERENCES accounts(id),
  name text NOT NULL,
  capacity integer NOT NULL CHECK (capacity BETWEEN 2 AND 8),
  matches_per_pair integer NOT NULL CHECK (matches_per_pair BETWEEN 1 AND 100),
  best_of integer NOT NULL CHECK (best_of IN (1,3)),
  engine_revision text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','open','running','preparing','finished','failed')),
  round_number integer NOT NULL DEFAULT 0 CHECK (round_number BETWEEN 0 AND 3),
  preparation_started_at timestamptz,
  preparation_ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS bot_sim_single_active_pilot ON bot_sim_tournaments((1))
  WHERE status IN ('draft','open','running','preparing');
DROP INDEX IF EXISTS bot_sim_single_pilot;

CREATE TABLE IF NOT EXISTS bot_sim_entries (
  tournament_id uuid NOT NULL REFERENCES bot_sim_tournaments(id),
  bot_id uuid NOT NULL REFERENCES ruleset_bots(id),
  version_id uuid NOT NULL,
  seat integer NOT NULL CHECK (seat > 0),
  PRIMARY KEY(tournament_id,bot_id), UNIQUE(tournament_id,seat),
  FOREIGN KEY(bot_id,version_id) REFERENCES ruleset_bot_versions(bot_id,id)
);
CREATE TABLE IF NOT EXISTS bot_sim_rounds (
  tournament_id uuid NOT NULL REFERENCES bot_sim_tournaments(id),
  number integer NOT NULL CHECK (number BETWEEN 1 AND 3),
  status text NOT NULL CHECK (status IN ('running','finished','failed')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  PRIMARY KEY(tournament_id,number)
);
CREATE TABLE IF NOT EXISTS bot_sim_round_versions (
  tournament_id uuid NOT NULL,
  round_number integer NOT NULL,
  bot_id uuid NOT NULL,
  version_id uuid NOT NULL,
  PRIMARY KEY(tournament_id,round_number,bot_id),
  FOREIGN KEY(tournament_id,round_number) REFERENCES bot_sim_rounds(tournament_id,number),
  FOREIGN KEY(tournament_id,bot_id) REFERENCES bot_sim_entries(tournament_id,bot_id),
  FOREIGN KEY(bot_id,version_id) REFERENCES ruleset_bot_versions(bot_id,id)
);

CREATE TABLE IF NOT EXISTS bot_sim_round_submissions (
  tournament_id uuid NOT NULL,
  round_number integer NOT NULL CHECK (round_number BETWEEN 2 AND 3),
  bot_id uuid NOT NULL,
  version_id uuid NOT NULL,
  submitted_at timestamptz NOT NULL,
  PRIMARY KEY(tournament_id,round_number,bot_id),
  FOREIGN KEY(tournament_id,bot_id) REFERENCES bot_sim_entries(tournament_id,bot_id),
  FOREIGN KEY(bot_id,version_id) REFERENCES ruleset_bot_versions(bot_id,id)
);

CREATE TABLE IF NOT EXISTS bot_sim_jobs (
  id uuid PRIMARY KEY,
  tournament_id uuid NOT NULL,
  round_number integer NOT NULL,
  bot_a uuid NOT NULL,
  bot_b uuid NOT NULL CHECK (bot_a <> bot_b),
  match_number integer NOT NULL CHECK (match_number > 0),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  seed integer NOT NULL CHECK (seed >= 0),
  start_seat smallint NOT NULL CHECK (start_seat IN (0,1)),
  status text NOT NULL CHECK (status IN ('pending','leased','finished','failed')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  worker_id text,
  lease_token uuid,
  lease_until timestamptz,
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  error_code text,
  winner smallint CHECK (winner IN (0,1)),
  UNIQUE(tournament_id,round_number,bot_a,bot_b,match_number),
  UNIQUE(tournament_id,round_number,ordinal),
  FOREIGN KEY(tournament_id,round_number,bot_a) REFERENCES bot_sim_round_versions(tournament_id,round_number,bot_id),
  FOREIGN KEY(tournament_id,round_number,bot_b) REFERENCES bot_sim_round_versions(tournament_id,round_number,bot_id),
  CHECK ((status = 'leased') = (lease_token IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS bot_sim_job_available ON bot_sim_jobs(tournament_id,round_number,available_at) WHERE status IN ('pending','leased');
CREATE TABLE IF NOT EXISTS bot_sim_games (
  job_id uuid NOT NULL REFERENCES bot_sim_jobs(id),
  number integer NOT NULL CHECK (number BETWEEN 1 AND 12),
  attempt integer NOT NULL CHECK (attempt > 0),
  winner smallint CHECK (winner IN (0,1)),
  result jsonb NOT NULL,
  manifest jsonb NOT NULL,
  PRIMARY KEY(job_id,number)
);
CREATE TABLE IF NOT EXISTS bot_sim_pages (
  job_id uuid NOT NULL REFERENCES bot_sim_jobs(id),
  game_number integer NOT NULL CHECK (game_number BETWEEN 1 AND 12),
  attempt integer NOT NULL CHECK (attempt > 0),
  page_number integer NOT NULL CHECK (page_number >= 0),
  object_key text NOT NULL,
  sha256 text NOT NULL CHECK (length(sha256)=64),
  bytes integer NOT NULL CHECK (bytes > 0),
  raw_bytes integer NOT NULL CHECK (raw_bytes > 0),
  first_cursor integer NOT NULL CHECK (first_cursor >= 0),
  frame_count integer NOT NULL CHECK (frame_count >= 0),
  PRIMARY KEY(job_id,game_number,attempt,page_number)
);
