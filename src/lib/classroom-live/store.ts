import { initialLiveGroup } from "./domain";
import type { LiveRosterSnapshot } from "./access";
import { createHash, randomUUID } from "node:crypto";
import type { Sql, TransactionSql } from "postgres";
import type { Locale } from "@/i18n/copy";
import { ClassroomLessonError } from "@/lib/classroom-lessons/domain";
import {
  getUaisCoreDatabasePool,
  getUaisCoreDatabaseReadiness,
} from "@/lib/db/core-database";
import { assertClassroomRecordWriteAllowed } from "@/lib/server/classroom-record-retention-store";
import type {
  LiveChoice,
  LiveGroup,
  LiveMessage,
  LiveRole,
  LiveRoom,
  LiveSession,
  LiveStage,
} from "./domain";

type Start = {
  questionId?: string;
  courseId: string;
  classId: string;
  lessonKey: string;
  activityId: string;
  groups: LiveRosterSnapshot[];
  actor: string;
  key: string;
  lang: Locale;
};
export type LiveActionInput = {
  sessionId: string;
  groupId: string;
  role: LiveRole;
  actor: string;
  author: string;
  key: string;
  stage?: LiveStage;
  text?: string;
  action: "message" | "help" | "advance" | "pause" | "resume";
};
type Row = Record<string, unknown>;
const stages: Record<Exclude<LiveStage, "done">, LiveStage> = {
  initial: "revision",
  revision: "conclusion",
  conclusion: "done",
};
function fail(status: number, reason: string): never {
  throw new ClassroomLessonError(status, reason);
}

// Select only columns intended for students. In particular, the checkpoint and
// its solution, the teacher guide, and instructor feedback never enter this query.
async function published(
  sql: Sql | TransactionSql,
  course: string,
  classId: string,
  activityId?: string,
) {
  return sql`SELECT l.external_key, v.id AS version_id, v.version_no,
      v.student_content->>'title' AS lesson_title, v.student_content->'questions' AS questions,
      a.id, a.title, a.title_i18n, a.instructions_i18n
    FROM uais_courses c JOIN uais_lessons l ON l.course_id=c.id
    JOIN uais_lesson_versions v ON v.lesson_id=l.id JOIN uais_assessments a ON a.lesson_version_id=v.id AND a.lesson_id=l.id
    WHERE c.slug=${course} AND l.status='published' AND a.status='published'
      AND a.target_class_external_id=${classId} AND v.target_class_ids ? ${classId}
      AND (${activityId ?? null}::uuid IS NULL OR a.id=${activityId ?? null}::uuid)
    ORDER BY l.position, v.version_no DESC, a.created_at, a.id`;
}
function choice(row: Row, lang: Locale, questionId?: string): LiveChoice {
  const titles = row.title_i18n as Record<string, string>;
  const instructions = row.instructions_i18n as Record<string, string>;
  const questions =
    (row.questions as { id: string; prompt: string }[] | null) ?? [];
  const selected = questionId
    ? questions.find((question) => question.id === questionId)
    : undefined;
  if (questionId && !selected) fail(400, "live-published-question-required");
  const other = lang === "en-US" ? "zh-CN" : "en-US";
  return {
    lessonKey: String(row.external_key),
    lessonTitle: String(row.lesson_title),
    activityId: String(row.id),
    version: Number(row.version_no),
    title: titles[lang] || titles[other] || String(row.title),
    ...(selected
      ? { questionId: selected.id }
      : {
          questions: questions.filter((q) => typeof q.id === "string" && q.id),
        }),
    brief:
      selected?.prompt ??
      [
        instructions[lang] || instructions[other],
        ...questions.map((q) => q.prompt),
      ]
        .filter(Boolean)
        .join("\n\n"),
  };
}
function group(row: Row): LiveGroup {
  return {
    id: String(row.group_id),
    name: String(row.name),
    members: Number(row.members),
    stage: row.stage as LiveStage,
    initial: String(row.initial),
    revision: String(row.revision),
    conclusion: String(row.conclusion),
    help: Boolean(row.help),
    paused: Boolean(row.paused),
    hostStatus: (row.lease_expired
      ? "failed"
      : row.host_status) as LiveGroup["hostStatus"],
  };
}
async function addGroups(
  tx: TransactionSql,
  sessionId: string,
  groups: LiveRosterSnapshot[],
) {
  if (!groups.length) return;
  await tx`INSERT INTO uais_classroom_live_groups AS saved(session_id,group_id,name,members,participant_accounts)
    SELECT ${sessionId}::uuid, r.id, r.name, r.members, r.accounts
    FROM jsonb_to_recordset(${JSON.stringify(groups)}::text::jsonb) AS r(id text,name text,members int,accounts text[])
    ORDER BY r.id ON CONFLICT (session_id,group_id) DO UPDATE SET
      name=EXCLUDED.name, members=EXCLUDED.members,
      participant_accounts=ARRAY(SELECT DISTINCT account FROM unnest(saved.participant_accounts || EXCLUDED.participant_accounts) AS account ORDER BY account)
    WHERE saved.name <> EXCLUDED.name OR saved.members <> EXCLUDED.members OR NOT saved.participant_accounts @> EXCLUDED.participant_accounts`;
}
// Course retention uses an exclusive course advisory lock while purging. Always
// acquire its shared counterpart before the session or group row lock.
async function lockSession(
  tx: TransactionSql,
  sessionId: string,
  exclusive = false,
) {
  const [scope] =
    await tx`SELECT course_external_id FROM uais_classroom_live_sessions WHERE id=${sessionId}`;
  if (!scope) fail(404, "live-session-not-found");
  await assertClassroomRecordWriteAllowed(tx, scope.course_external_id);
  const [session] = exclusive
    ? await tx`SELECT ended_at FROM uais_classroom_live_sessions WHERE id=${sessionId} FOR UPDATE`
    : await tx`SELECT ended_at FROM uais_classroom_live_sessions WHERE id=${sessionId} FOR SHARE`;
  if (!session) fail(404, "live-session-not-found");
  return session;
}

export function createLiveStore(env: Record<string, string | undefined>) {
  if (getUaisCoreDatabaseReadiness(env).status !== "ready")
    fail(503, "core-database-required");
  const { sql } = getUaisCoreDatabasePool({ env });
  return {
    async choices(
      courseId: string,
      classId: string,
      lang: Locale,
    ): Promise<LiveChoice[]> {
      return (await published(sql, courseId, classId)).map((r) =>
        choice(r, lang),
      );
    },
    async find(
      courseId: string,
      classId: string,
      sessionId?: string,
      lang: Locale = "zh-CN",
      student?: string,
    ): Promise<LiveSession | null> {
      const [s] =
        await sql`SELECT id, public_choices, ended_at FROM uais_classroom_live_sessions WHERE course_external_id=${courseId}
        AND class_external_id=${classId} AND (${sessionId ?? null}::uuid IS NULL OR id=${sessionId ?? null}::uuid)
        AND (ended_at IS NULL OR ${student ?? null}::text IS NULL OR EXISTS (
          SELECT 1 FROM uais_classroom_live_groups g WHERE g.session_id=uais_classroom_live_sessions.id AND ${student ?? null}::text=ANY(g.participant_accounts)))
        ORDER BY (ended_at IS NULL) DESC, started_at DESC, id DESC LIMIT 1`;
      return s
        ? {
            ...(s.public_choices[lang] as LiveChoice),
            id: s.id,
            courseId,
            classId,
            status: s.ended_at ? "ended" : "active",
          }
        : null;
    },
    async history(
      courseId: string,
      classId: string,
      lang: Locale,
      student?: string,
    ): Promise<
      Pick<
        LiveSession,
        "id" | "lessonKey" | "lessonTitle" | "title" | "status" | "activityId"
      >[]
    > {
      const rows =
        await sql`SELECT id, ended_at, assessment_id, public_choices->${lang}::text->>'title' AS title,
        public_choices->${lang}::text->>'lessonKey' AS lesson_key, public_choices->${lang}::text->>'lessonTitle' AS lesson_title
        FROM uais_classroom_live_sessions WHERE course_external_id=${courseId} AND class_external_id=${classId}
        AND (ended_at IS NULL OR ${student ?? null}::text IS NULL OR EXISTS (
          SELECT 1 FROM uais_classroom_live_groups g WHERE g.session_id=uais_classroom_live_sessions.id AND ${student ?? null}::text=ANY(g.participant_accounts)))
        ORDER BY (ended_at IS NULL) DESC,started_at DESC,id DESC LIMIT 20`;
      return rows.map((s) => ({
        id: s.id,
        lessonKey: s.lesson_key,
        lessonTitle: s.lesson_title,
        title: s.title,
        activityId: s.assessment_id,
        status: s.ended_at ? "ended" : "active",
      }));
    },
    async start(input: Start): Promise<string> {
      const { courseId, classId, actor, key, activityId, lessonKey } = input;
      return sql.begin(async (tx) => {
        await assertClassroomRecordWriteAllowed(tx, courseId);
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["live-class", courseId, classId])},0))`;
        const [prior] =
          await tx`SELECT id, assessment_id, public_choices FROM uais_classroom_live_sessions WHERE course_external_id=${courseId}
          AND class_external_id=${classId} AND started_by=${actor} AND start_key=${key}`;
        if (prior) {
          if (
            prior.assessment_id !== activityId ||
            prior.public_choices[input.lang].lessonKey !== lessonKey ||
            prior.public_choices[input.lang].questionId !== input.questionId
          )
            fail(409, "live-idempotency-conflict");
          return String(prior.id);
        }
        const [active] =
          await tx`SELECT 1 FROM uais_classroom_live_sessions WHERE course_external_id=${courseId} AND class_external_id=${classId} AND ended_at IS NULL`;
        if (active) fail(409, "live-session-already-active");
        // Coordinate an archive/republish with eligibility at the moment of start.
        await tx`SELECT id FROM uais_assessments WHERE id=${activityId} FOR SHARE`;
        const [task] = await published(tx, courseId, classId, activityId);
        if (!task || task.external_key !== lessonKey)
          fail(404, "live-published-activity-required");
        const snapshot = {
          "en-US": choice(task, "en-US", input.questionId),
          "zh-CN": choice(task, "zh-CN", input.questionId),
        };
        const [s] =
          await tx`INSERT INTO uais_classroom_live_sessions(course_external_id,class_external_id,assessment_id,lesson_version_id,public_choices,started_by,start_key)
          VALUES(${courseId},${classId},${activityId},${task.version_id},${JSON.stringify(snapshot)}::text::jsonb,${actor},${key}) RETURNING id`;
        await addGroups(tx, s.id, input.groups);
        return String(s.id);
      });
    },
    async end(
      sessionId: string,
      roster: LiveRosterSnapshot[] = [],
    ): Promise<void> {
      await sql.begin(async (tx) => {
        if ((await lockSession(tx, sessionId, true)).ended_at) return;
        await addGroups(tx, sessionId, roster);
        await tx`UPDATE uais_classroom_live_sessions SET ended_at=now() WHERE id=${sessionId}`;
        await tx`UPDATE uais_classroom_live_groups SET host_token=NULL,claimed_at=NULL,host_status='pending' WHERE session_id=${sessionId} AND host_status='running'`;
      });
    },
    async isActive(sessionId: string): Promise<boolean> {
      const [row] =
        await sql`SELECT ended_at IS NULL AS active FROM uais_classroom_live_sessions WHERE id=${sessionId}`;
      return row?.active === true;
    },
    async archivedGroups(
      sessionId: string,
      student?: string,
    ): Promise<LiveGroup[]> {
      const rows =
        await sql`SELECT *, cardinality(participant_accounts) AS participant_count
        FROM uais_classroom_live_groups
        WHERE session_id=${sessionId} AND (${student ?? null}::text IS NULL OR ${student ?? null}::text=ANY(participant_accounts))
        ORDER BY name,group_id`;
      return rows.map((row) => ({
        ...group(row),
        members: Number(row.participant_count),
      }));
    },
    async currentGroups(
      sessionId: string,
      roster: LiveRosterSnapshot[],
    ): Promise<LiveGroup[]> {
      if (!roster.length) return [];
      const rows =
        await sql`SELECT *, claimed_at<now()-interval '90 seconds' AS lease_expired FROM uais_classroom_live_groups
        WHERE session_id=${sessionId} AND group_id=ANY(${sql.array(roster.map((g) => g.id))}::text[])`;
      const byId = new Map(rows.map((row) => [row.group_id, row]));
      const changes = roster.filter((g) => {
        const stored = byId.get(g.id);
        return (
          !stored ||
          stored.name !== g.name ||
          stored.members !== g.members ||
          g.accounts.some(
            (account) => !stored.participant_accounts.includes(account),
          )
        );
      });
      if (changes.length) {
        await sql.begin(async (tx) => {
          if (!(await lockSession(tx, sessionId)).ended_at)
            await addGroups(tx, sessionId, changes);
        });
      }
      return roster.map((g) => {
        const stored = byId.get(g.id);
        return stored
          ? { ...group(stored), name: g.name, members: g.members }
          : initialLiveGroup(g);
      });
    },
    async readRoom(
      sessionId: string,
      groupId: string,
    ): Promise<LiveRoom | null> {
      // A consistent snapshot pairs the stage with its corresponding transcript.
      return sql.begin(
        "isolation level repeatable read read only",
        async (tx) => {
          const [r] =
            await tx`SELECT *, claimed_at<now()-interval '90 seconds' AS lease_expired FROM uais_classroom_live_groups WHERE session_id=${sessionId} AND group_id=${groupId}`;
          if (!r) return null;
          const messages =
            await tx`SELECT id,role,author,body,created_at FROM uais_classroom_live_messages
          WHERE session_id=${sessionId} AND group_id=${groupId} AND body IS NOT NULL ORDER BY sequence`;
          return {
            ...group(r),
            messages: messages.map((m): LiveMessage => ({
              id: m.id,
              role: m.role,
              author: m.author,
              text: m.body,
              createdAt: new Date(m.created_at).toISOString(),
            })),
          };
        },
      );
    },
    async ensureGroups(
      sessionId: string,
      groups: LiveRosterSnapshot[],
    ): Promise<void> {
      if (!groups.length) return;
      await sql.begin(async (tx) => {
        if (!(await lockSession(tx, sessionId)).ended_at)
          await addGroups(tx, sessionId, groups);
      });
    },
    async act(input: LiveActionInput): Promise<void> {
      const { sessionId, groupId, actor, role, author, key, action } = input;
      const body = input.text?.trim() ?? "";
      const hash = createHash("sha256")
        .update(JSON.stringify([action, role, input.stage ?? null, body]))
        .digest("hex");
      await sql.begin(async (tx) => {
        const session = await lockSession(tx, sessionId);
        const [g] =
          await tx`SELECT * FROM uais_classroom_live_groups WHERE session_id=${sessionId} AND group_id=${groupId} FOR UPDATE`;
        if (!g) fail(404, "live-group-not-found");
        const [prior] =
          await tx`SELECT request_hash FROM uais_classroom_live_messages WHERE session_id=${sessionId} AND group_id=${groupId} AND actor=${actor} AND request_key=${key}`;
        if (prior) {
          if (prior.request_hash !== hash)
            fail(409, "live-idempotency-conflict");
          return;
        }
        if (session.ended_at) fail(409, "live-session-ended");
        const stage = g.stage as LiveStage;
        switch (action) {
          case "message":
            if (!body) fail(400, "live-message-required");
            if (role === "teacher" && g.help)
              await tx`UPDATE uais_classroom_live_groups SET help=false WHERE session_id=${sessionId} AND group_id=${groupId}`;
            break;
          case "help":
            await tx`UPDATE uais_classroom_live_groups SET help=${role === "student"} WHERE session_id=${sessionId} AND group_id=${groupId}`;
            break;
          case "pause":
          case "resume":
            if (role !== "teacher") fail(403, "live-teacher-required");
            await tx`UPDATE uais_classroom_live_groups SET paused=${action === "pause"},
                host_status=CASE WHEN host_status='running' AND ${action === "pause"} THEN 'failed' ELSE host_status END,
                next_retry_at=CASE WHEN host_status='running' AND ${action === "pause"} THEN now()+interval '15 seconds' ELSE next_retry_at END,
                host_token=CASE WHEN ${action === "pause"} THEN NULL ELSE host_token END, claimed_at=CASE WHEN ${action === "pause"} THEN NULL ELSE claimed_at END
              WHERE session_id=${sessionId} AND group_id=${groupId}`;
            break;
          case "advance":
            if (stage === "done" || input.stage !== stage)
              fail(409, "live-stage-changed");
            if (!body && role !== "teacher")
              fail(400, "live-evidence-required");
            await tx`UPDATE uais_classroom_live_groups SET stage=${stages[stage]},
              initial=CASE WHEN ${stage}='initial' THEN ${body} ELSE initial END,
              revision=CASE WHEN ${stage}='revision' THEN ${body} ELSE revision END,
              conclusion=CASE WHEN ${stage}='conclusion' THEN ${body} ELSE conclusion END,
              host_status='pending',host_token=NULL,claimed_at=NULL,host_attempts=0,next_retry_at=NULL WHERE session_id=${sessionId} AND group_id=${groupId}`;
            break;
        }
        const visible =
          action === "message" || (action === "advance" && body) ? body : null;
        await tx`INSERT INTO uais_classroom_live_messages(session_id,group_id,role,actor,author,request_key,request_hash,stage,body)
          VALUES(${sessionId},${groupId},${role},${actor},${author},${key},${hash},${stage},${visible})`;
      });
    },
    async claimHost(
      sessionId: string,
      groupId: string,
      stage: LiveStage,
      allowRetry: boolean,
    ): Promise<string | null> {
      if (stage === "done") return null;
      return sql.begin(async (tx) => {
        if ((await lockSession(tx, sessionId)).ended_at) return null;
        const token = randomUUID();
        const [r] =
          await tx`UPDATE uais_classroom_live_groups SET host_status='running',host_token=${token},claimed_at=clock_timestamp(),host_attempts=host_attempts+1,next_retry_at=NULL
          WHERE session_id=${sessionId} AND group_id=${groupId} AND stage=${stage} AND NOT paused AND host_attempts<3 AND
            (host_status='pending' OR (${allowRetry} AND ((host_status='failed' AND next_retry_at<=clock_timestamp()) OR
              (host_status='running' AND claimed_at<clock_timestamp()-interval '90 seconds')))) RETURNING host_token`;
        return r ? token : null;
      });
    },
    async finishHost(
      sessionId: string,
      groupId: string,
      stage: LiveStage,
      token: string,
      text: string | null,
    ): Promise<void> {
      await sql.begin(async (tx) => {
        if ((await lockSession(tx, sessionId)).ended_at) return;
        const body = text?.trim();
        const [r] =
          await tx`UPDATE uais_classroom_live_groups SET host_status=${body ? "ready" : "failed"},host_token=NULL,claimed_at=NULL,
          next_retry_at=CASE WHEN ${!body} THEN clock_timestamp()+interval '15 seconds' ELSE NULL END
          WHERE session_id=${sessionId} AND group_id=${groupId} AND stage=${stage} AND host_token=${token} AND NOT paused AND claimed_at>=clock_timestamp()-interval '90 seconds' RETURNING group_id`;
        if (r && body)
          await tx`INSERT INTO uais_classroom_live_messages(session_id,group_id,role,author,stage,body)
          VALUES(${sessionId},${groupId},'assistant','AI',${stage},${body})`;
      });
    },
  };
}
