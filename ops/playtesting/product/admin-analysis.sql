-- Staff analyses of archived series, their agent forks and the append-only version history.
-- Kept forever: matches with a live analysis are exempt from history pruning.
CREATE TABLE IF NOT EXISTS admin_analyses (
  id uuid PRIMARY KEY,
  match_id uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  author_account_id uuid NOT NULL REFERENCES accounts(id),
  model text,
  featured boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  overview jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES accounts(id)
);
CREATE INDEX IF NOT EXISTS admin_analyses_by_match ON admin_analyses(match_id, created_at) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS admin_analyses_one_featured ON admin_analyses(match_id) WHERE featured AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS admin_analysis_games (
  analysis_id uuid NOT NULL REFERENCES admin_analyses(id) ON DELETE CASCADE,
  game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  archive_revision text,
  eligible integer CHECK (eligible >= 0),
  summary text,
  turning_point jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (analysis_id, game_id)
);

CREATE TABLE IF NOT EXISTS admin_analysis_entries (
  analysis_id uuid NOT NULL REFERENCES admin_analyses(id) ON DELETE CASCADE,
  game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  event_cursor integer NOT NULL CHECK (event_cursor >= 0),
  seat_key text NOT NULL,
  archive_revision text NOT NULL,
  frame_cursor integer NOT NULL CHECK (frame_cursor >= 0),
  turn integer,
  action_kind text NOT NULL,
  action_text text NOT NULL,
  action_card text,
  evidence_basis text NOT NULL,
  frame_quality text NOT NULL,
  assessment text NOT NULL CHECK (assessment IN ('exceptional','optimal','sound','acceptable','small_loss','decisive_loss','equivalent','insufficient','trivial')),
  category text NOT NULL CHECK (category IN ('brilliant','best','good','acceptable','inaccuracy','blunder','equivalent','insufficient','unrated')),
  confidence text NOT NULL CHECK (confidence IN ('low','medium','high')),
  rubric_version integer NOT NULL,
  rationale text NOT NULL,
  benefit text NOT NULL,
  risk text NOT NULL,
  retrospective text,
  trivial boolean NOT NULL DEFAULT false,
  alternatives jsonb NOT NULL DEFAULT '[]',
  opponent_responses jsonb NOT NULL DEFAULT '[]',
  sources jsonb NOT NULL DEFAULT '[]',
  decision_evidence jsonb,
  content_hash text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  author_account_id uuid NOT NULL REFERENCES accounts(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (analysis_id, game_id, event_cursor, seat_key)
);

CREATE TABLE IF NOT EXISTS admin_analysis_revisions (
  analysis_id uuid NOT NULL REFERENCES admin_analyses(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  author_account_id uuid NOT NULL REFERENCES accounts(id),
  model text,
  tool text NOT NULL,
  summary text NOT NULL,
  payload jsonb,
  PRIMARY KEY (analysis_id, revision)
);

CREATE TABLE IF NOT EXISTS analysis_forks (
  id uuid PRIMARY KEY,
  analysis_id uuid NOT NULL REFERENCES admin_analyses(id) ON DELETE CASCADE,
  parent_fork_id uuid REFERENCES analysis_forks(id) ON DELETE CASCADE,
  source_game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  source_fork_id uuid REFERENCES analysis_forks(id) ON DELETE CASCADE,
  source_cursor integer NOT NULL CHECK (source_cursor >= 0),
  title text NOT NULL,
  hypothesis text NOT NULL,
  conclusion text,
  result jsonb,
  status text NOT NULL CHECK (status IN ('starting','waiting','replaying','live','paused','stopped','ended','diverged','failed')),
  seats jsonb NOT NULL,
  current_segment integer NOT NULL DEFAULT 1,
  auto_resume boolean NOT NULL DEFAULT false,
  error jsonb,
  author_account_id uuid NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS analysis_forks_by_analysis ON analysis_forks(analysis_id, created_at);

CREATE TABLE IF NOT EXISTS analysis_fork_segments (
  fork_id uuid NOT NULL REFERENCES analysis_forks(id) ON DELETE CASCADE,
  segment integer NOT NULL CHECK (segment >= 1),
  table_id uuid,
  table_password text,
  room_id uuid,
  match_id uuid,
  game_id uuid,
  object_key text,
  checksum text,
  status text NOT NULL DEFAULT 'starting',
  frames integer NOT NULL DEFAULT 0,
  inputs integer NOT NULL DEFAULT 0,
  review_version integer,
  archived_at timestamptz,
  PRIMARY KEY (fork_id, segment)
);
-- The segment game's own seats ({seatKey, playerId, name}) from ReplayInfo.analysisFork: every segment is a new
-- game with new player IDs and the pilots' names, mapped back to the source seats when the fork is read.
ALTER TABLE analysis_fork_segments ADD COLUMN IF NOT EXISTS seats jsonb;
CREATE INDEX IF NOT EXISTS analysis_fork_segments_by_table ON analysis_fork_segments(table_id);
CREATE INDEX IF NOT EXISTS analysis_fork_segments_by_match ON analysis_fork_segments(match_id);

-- Agent pilots join a reserved seat with a single-use capability; humans use the ordinary invitation.
CREATE TABLE IF NOT EXISTS analysis_fork_invitations (
  token text PRIMARY KEY,
  fork_id uuid NOT NULL REFERENCES analysis_forks(id) ON DELETE CASCADE,
  segment integer NOT NULL,
  seat_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('agent','human')),
  claimed_engine_key text,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fork_id, segment, seat_key)
);

ALTER TABLE invitations ADD COLUMN IF NOT EXISTS analysis_fork_id uuid;
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS analysis_fork_seat text;

-- Who can read an analysis without the staff role: anyone once a tournament pairing is completed and its
-- tournament ended, or the participants of a finished private match.
CREATE OR REPLACE FUNCTION admin_analysis_tournament(match uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM matches m JOIN tournament_pairings p
    ON p.id=tournament_pairing_for_table(m.table_id) OR p.match_id=m.id WHERE m.id=match)
$$;
CREATE OR REPLACE FUNCTION admin_analysis_public(match uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM matches m JOIN tournament_pairings p
    ON p.id=tournament_pairing_for_table(m.table_id) OR p.match_id=m.id
    JOIN tournaments t ON t.id=p.tournament_id
    WHERE m.id=match AND m.status<>'active' AND p.completed AND p.result_reason IS DISTINCT FROM 'cancelled'
      AND t.status IN ('finished','cancelled'))
$$;
CREATE OR REPLACE FUNCTION admin_analysis_visible(match uuid, account uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT admin_analysis_public(match) OR (account IS NOT NULL AND NOT admin_analysis_tournament(match) AND EXISTS (
    SELECT 1 FROM matches m JOIN games g ON g.match_id=m.id JOIN game_players p ON p.game_id=g.id
    WHERE m.id=match AND m.status<>'active' AND p.engine_key IN (
      SELECT username_key FROM accounts WHERE id=account AND enabled
      UNION ALL SELECT engine_key FROM agent_grants WHERE account_id=account)))
$$;
