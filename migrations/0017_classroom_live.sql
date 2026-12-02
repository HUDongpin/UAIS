-- One live activity per class. Keep the exact public version that the class saw.
CREATE TABLE uais_classroom_live_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_external_id text NOT NULL,
  class_external_id text NOT NULL,
  assessment_id uuid NOT NULL REFERENCES uais_assessments(id) ON DELETE RESTRICT,
  lesson_version_id uuid NOT NULL REFERENCES uais_lesson_versions(id) ON DELETE RESTRICT,
  public_choices jsonb NOT NULL CHECK (jsonb_typeof(public_choices) = 'object'),
  started_by text NOT NULL,
  start_key text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  UNIQUE (course_external_id, class_external_id, started_by, start_key)
);
CREATE UNIQUE INDEX uais_classroom_live_active_class_idx
  ON uais_classroom_live_sessions(course_external_id, class_external_id) WHERE ended_at IS NULL;
CREATE INDEX uais_classroom_live_class_history_idx
  ON uais_classroom_live_sessions(course_external_id, class_external_id, started_at DESC);

CREATE TABLE uais_classroom_live_groups (
  session_id uuid NOT NULL REFERENCES uais_classroom_live_sessions(id) ON DELETE CASCADE,
  group_id text NOT NULL,
  name text NOT NULL,
  members integer NOT NULL CHECK (members >= 0),
  participant_accounts text[] NOT NULL DEFAULT ARRAY[]::text[],
  stage text NOT NULL DEFAULT 'initial' CHECK (stage IN ('initial','revision','conclusion','done')),
  initial text NOT NULL DEFAULT '',
  revision text NOT NULL DEFAULT '',
  conclusion text NOT NULL DEFAULT '',
  help boolean NOT NULL DEFAULT false,
  paused boolean NOT NULL DEFAULT false,
  host_status text NOT NULL DEFAULT 'pending' CHECK (host_status IN ('pending','running','ready','failed')),
  host_token uuid,
  claimed_at timestamptz,
  host_attempts integer NOT NULL DEFAULT 0 CHECK (host_attempts BETWEEN 0 AND 3),
  next_retry_at timestamptz,
  PRIMARY KEY (session_id, group_id),
  CHECK ((host_status='running') = (host_token IS NOT NULL)),
  CHECK ((host_token IS NULL) = (claimed_at IS NULL))
);

-- The ordered log also remembers successful client command keys. Only rows with
-- visible text enter the public transcript. Course purge cascades to these rows.
CREATE TABLE uais_classroom_live_messages (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  session_id uuid NOT NULL,
  group_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('student','teacher','assistant')),
  actor text,
  author text NOT NULL,
  request_key text,
  request_hash text,
  stage text NOT NULL CHECK (stage IN ('initial','revision','conclusion','done')),
  body text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (session_id,group_id) REFERENCES uais_classroom_live_groups(session_id,group_id) ON DELETE CASCADE,
  UNIQUE (session_id,group_id,actor,request_key),
  CHECK ((role='assistant' AND actor IS NULL AND request_key IS NULL AND request_hash IS NULL AND body IS NOT NULL)
    OR (role<>'assistant' AND actor IS NOT NULL AND request_key IS NOT NULL AND request_hash IS NOT NULL))
);
CREATE INDEX uais_classroom_live_room_message_idx
  ON uais_classroom_live_messages(session_id, group_id, sequence) WHERE body IS NOT NULL;
CREATE UNIQUE INDEX uais_classroom_live_stage_prompt_idx
  ON uais_classroom_live_messages(session_id, group_id, stage) WHERE role='assistant';
