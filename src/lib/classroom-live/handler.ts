import { classroomLiveReading } from "@/lib/server/classroom-live-reading";
import { ClassroomLessonError } from "@/lib/classroom-lessons/domain";
import { isSameOriginClassroomRequest } from "@/lib/server/classroom-request-origin";
import { ClassroomRecordRetentionError } from "@/lib/server/classroom-record-retention-store";
import { isLearningChatroomGroupsEnabled } from "@/lib/server/learning-chatroom-groups-flag";
import { authorizeLive } from "./access";
import {
  initialLiveGroup,
  type LiveSession,
  type LiveStage,
  type LiveView,
} from "./domain";
import { generateMathPrompt } from "./math-host";
import { createLiveStore } from "./store";

type Env = Record<string, string | undefined>;
type Dependencies = {
  env?: Env;
  authorize?: typeof authorizeLive;
  store?: typeof createLiveStore;
  host?: typeof generateMathPrompt;
};
const headers = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};
function reject(status: number, reason: string): never {
  throw new ClassroomLessonError(status, reason);
}
function identifier(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/.test(value)
  )
    reject(400, "classroom-id-invalid");
  return value;
}
function uuid(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
  )
    reject(400, "classroom-id-invalid");
  return value;
}
function writableStage(value: unknown): Exclude<LiveStage, "done"> {
  if (value !== "initial" && value !== "revision" && value !== "conclusion")
    reject(400, "classroom-stage-required");
  return value;
}
async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (!isSameOriginClassroomRequest(request))
    reject(403, "same-origin-required");
  if (!request.headers.get("content-type")?.includes("application/json"))
    reject(415, "json-required");
  const reader = request.body?.getReader();
  if (!reader) reject(400, "classroom-request-invalid");
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 32_768) {
      await reader.cancel();
      reject(413, "classroom-request-too-large");
    }
    chunks.push(value);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {
    /* Malformed JSON uses the same public error as a non-object body. */
  }
  return reject(400, "classroom-request-invalid");
}
function evidence(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 4000 ||
    value.includes("\u0000")
  )
    reject(400, "classroom-text-invalid");
  return value.trim();
}

export function createLiveHandler(deps: Dependencies = {}) {
  return async (request: Request) => {
    try {
      const env = deps.env ?? process.env;
      const read = request.method === "GET";
      const input: Record<string, unknown> = read
        ? Object.fromEntries(new URL(request.url).searchParams)
        : await readBody(request);
      const courseId = identifier(input.courseId),
        classId = identifier(input.classId);
      const lang = input.lang === "en-US" ? "en-US" : "zh-CN";
      const access = await (deps.authorize ?? authorizeLive)(
        request,
        env,
        courseId,
        classId,
      );
      const groupsEnabled = isLearningChatroomGroupsEnabled(env);
      const teacher = access.role === "teacher";
      const db = (deps.store ?? createLiveStore)(env);
      const reply = (value: unknown) => Response.json(value, { headers });
      if (read && input.choices === "1") {
        if (!teacher) reject(403, "teacher-classroom-access-required");
        return reply({ choices: await db.choices(courseId, classId, lang) });
      }
      const student = teacher ? undefined : access.account;
      if (read && input.history === "1")
        return reply({
          sessions: await db.history(courseId, classId, lang, student),
        });
      const sessionId =
        input.sessionId === undefined ? undefined : uuid(input.sessionId);
      const groupId =
        input.groupId === undefined ? undefined : identifier(input.groupId);
      const selected = groupId
        ? access.groups.find((g) => g.id === groupId)
        : undefined;
      if (groupId && !groupsEnabled) reject(403, "classroom-group-unavailable");
      const session = await db.find(
        courseId,
        classId,
        sessionId,
        lang,
        student,
      );
      if (sessionId && !session) reject(404, "classroom-session-not-found");
      if (read) {
        const scope = groupsEnabled ? access.groups : [];
        async function project(snapshot: LiveSession | null) {
          let groups = scope.map(initialLiveGroup);
          if (groupsEnabled && snapshot) {
            groups =
              snapshot.status === "ended"
                ? await db.archivedGroups(snapshot.id, student)
                : await db.currentGroups(snapshot.id, scope);
          }
          const visible = groupId
            ? groups.find((item) => item.id === groupId)
            : undefined;
          let group = null;
          if (snapshot && visible) {
            const saved = await db.readRoom(snapshot.id, visible.id);
            group = saved
              ? { ...saved, name: visible.name, members: visible.members }
              : snapshot.status === "active"
                ? { ...visible, messages: [] }
                : null;
          }
          return {
            session: snapshot,
            groups,
            group,
            groupsEnabled,
            rosterGroupCount: scope.filter((g) => g.members > 0).length,
            unassigned: access.unassigned,
            role: access.role,
          } satisfies LiveView;
        }
        let view = await project(session);
        // The teacher may end a class while an open-page poll is collecting a
        // changed roster and reading its group. Never release that active view
        // after closure without consulting the participant snapshot.
        if (session?.status === "active" && !(await db.isActive(session.id))) {
          const closed = await db.find(
            courseId,
            classId,
            session.id,
            lang,
            student,
          );
          if (!closed) reject(404, "classroom-session-not-found");
          view = await project(closed);
        }
        if (groupId && !view.groups.some((item) => item.id === groupId))
          reject(403, "classroom-group-unavailable");
        const reading = view.session
          ? classroomLiveReading(view.session, lang)
          : undefined;
        return reply(reading ? { ...view, reading } : view);
      }
      if (!groupsEnabled && input.action !== "end")
        reject(409, "classroom-groups-disabled");
      const key = identifier(request.headers.get("idempotency-key"));
      if (input.action === "start") {
        if (!teacher) reject(403, "teacher-classroom-access-required");
        if (!access.groups.some((g) => g.members > 0))
          reject(409, "classroom-groups-required");
        const id = await db.start({
          courseId,
          classId,
          lessonKey: identifier(input.lessonKey),
          activityId: uuid(input.activityId),
          questionId:
            input.questionId === undefined
              ? undefined
              : identifier(input.questionId),
          groups: access.groups,
          actor: access.account,
          key,
          lang,
        });
        return reply({ id });
      }
      if (!sessionId || !session) reject(404, "classroom-session-not-found");
      if (input.action === "end") {
        if (!teacher) reject(403, "teacher-classroom-access-required");
        await db.end(session.id, access.groups);
        return reply({ ok: true });
      }
      if (!groupId || !selected) reject(403, "classroom-group-unavailable");
      const action = input.action;
      if ((action === "pause" || action === "resume") && !teacher)
        reject(403, "teacher-classroom-access-required");
      if (session.status === "active")
        await db.ensureGroups(session.id, [selected]);
      if (action === "host") {
        if (session.status !== "active") reject(409, "classroom-session-ended");
        const stage = writableStage(input.stage);
        const token = await db.claimHost(
          session.id,
          groupId,
          stage,
          input.retry === true,
        );
        if (!token) return reply({ ok: true });
        let text: string | null = null;
        try {
          const room = await db.readRoom(session.id, groupId);
          if (room && room.stage === stage && !room.paused)
            text = await (deps.host ?? generateMathPrompt)(
              env,
              session,
              room,
              lang,
            );
        } catch {
          /* Keep all human contributions available if hosting fails. */
        }
        await db.finishHost(session.id, groupId, stage, token, text);
        return reply({ ok: true });
      }
      if (
        action !== "message" &&
        action !== "help" &&
        action !== "advance" &&
        action !== "pause" &&
        action !== "resume"
      )
        reject(400, "classroom-action-invalid");
      const text =
        action === "message" || action === "advance"
          ? evidence(input.text)
          : undefined;
      await db.act({
        sessionId: session.id,
        groupId,
        action,
        role: access.role,
        actor: access.account,
        author: access.displayName,
        stage: action === "advance" ? writableStage(input.stage) : undefined,
        text,
        key,
      });
      return reply({ ok: true });
    } catch (error) {
      if (
        error instanceof ClassroomLessonError ||
        error instanceof ClassroomRecordRetentionError
      )
        return Response.json(
          { reasonCode: error.reasonCode },
          { status: error.status, headers },
        );
      return Response.json(
        { reasonCode: "classroom-live-unavailable" },
        { status: 503, headers },
      );
    }
  };
}
