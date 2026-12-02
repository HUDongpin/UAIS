// @vitest-environment node
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { createLiveHandler } from "@/lib/classroom-live/handler";
import type { LiveAccess } from "@/lib/classroom-live/access";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createLiveStore,
  type LiveActionInput,
} from "@/lib/classroom-live/store";
import { createClassroomRecordRetentionStore } from "@/lib/server/classroom-record-retention-store";
import { resetUaisCoreDatabasePoolForTesting } from "@/lib/db/core-database";

const url = process.env.UAIS_CLASSROOM_LIVE_TEST_URL;
const safe =
  url &&
  new URL(url).hostname === "127.0.0.1" &&
  new URL(url).pathname === "/uais_classroom_live_test";
describe.skipIf(!safe)("Postgres classroom session and group stages", () => {
  const env = { UAIS_CORE_DATABASE_URL: url };
  let actor: string;
  let courseId: string;
  const classId = "class-a";
  const lessonKey = "lesson-a";
  const groups = [
    { id: "a", name: "A", members: 3, accounts: ["a-1", "a-2", "a-3"] },
    { id: "b", name: "B", members: 3, accounts: ["b-1", "b-2", "b-3"] },
  ];
  let sql: ReturnType<typeof postgres>;
  let store: ReturnType<typeof createLiveStore>;
  let activityId: string;
  beforeAll(async () => {
    sql = postgres(url!, { max: 3 });
    expect(
      await sql`SELECT 1 FROM uais_environment_guard WHERE enabled AND environment='isolated-uais-db-test'`,
    ).toHaveLength(1);
  });
  beforeEach(async () => {
    actor = `teacher-${randomUUID()}`;
    courseId = `course-${randomUUID()}`;
    const [u] =
      await sql`INSERT INTO uais_users(account,display_name,role,status) VALUES(${actor},'Teacher','teacher','active') RETURNING id`;
    const [c] =
      await sql`INSERT INTO uais_courses(slug, title,teacher_id,status) VALUES(${courseId},'Course',${u.id},'published') RETURNING id`;
    await sql`INSERT INTO uais_teaching_course_management_snapshots(snapshot_key,database,revision,updated_at) VALUES(${courseId},${JSON.stringify({ courses: [{ courseId, ownerTeacherId: actor }] })}::text::jsonb,'1',now())`;
    const [l] =
      await sql`INSERT INTO uais_lessons(course_id,external_key,position,title,status,content_kind) VALUES(${c.id},${lessonKey},1,'Lesson','published','authored') RETURNING id`;
    const [v] =
      await sql`INSERT INTO uais_lesson_versions(lesson_id,version_no,primary_locale,student_content,teacher_guide,target_class_ids,draft_revision,published_by)
      VALUES(${l.id},1,'zh-CN','{"title":"Pinned lesson","questions":[{"prompt":"Legacy?"},{"id":"q1","prompt":"Why?"}]}','{"notes":"SECRET_REFERENCE"}','["class-a"]',1,${u.id}) RETURNING id`;
    const [a] =
      await sql`INSERT INTO uais_assessments(lesson_id,lesson_version_id,type,title,status,title_i18n,instructions_i18n,target_class_external_id)
      VALUES(${l.id},${v.id},'assignment','activity','published','{"zh-CN":"小组任务","en-US":"Group task"}','{"zh-CN":"解释","en-US":"Explain"}',${classId}) RETURNING id`;
    activityId = a.id;
    store = createLiveStore(env);
  });
  afterAll(async () => {
    await resetUaisCoreDatabasePoolForTesting();
    await sql?.end();
  });
  const start = () => ({
    actor,
    courseId,
    classId,
    lessonKey,
    activityId,
    groups,
    key: randomUUID(),
    lang: "en-US" as const,
  });
  function act(
    sessionId: string,
    action: LiveActionInput["action"],
    extra: Partial<LiveActionInput> = {},
  ): LiveActionInput {
    return {
      sessionId,
      groupId: "a",
      role: "student",
      actor: "student-one",
      author: "One",
      key: randomUUID(),
      action,
      ...extra,
    };
  }
  it("isolates class targets, starts one session under contention, and pins its public snapshot", async () => {
    expect(await store.choices(courseId, "another-class", "en-US")).toEqual([]);
    expect(await store.choices(courseId, classId, "en-US")).toEqual([
      {
        lessonKey,
        activityId,
        lessonTitle: "Pinned lesson",
        version: 1,
        title: "Group task",
        brief: "Explain\n\nLegacy?\n\nWhy?",
        questions: [{ id: "q1", prompt: "Why?" }],
      },
    ]);
    const args = start();
    const ids = await Promise.all([store.start(args), store.start(args)]);
    expect(ids[0]).toEqual(ids[1]);
    await expect(store.start(start())).rejects.toMatchObject({
      reasonCode: "live-session-already-active",
    });
    const id = ids[0];
    await sql`UPDATE uais_assessments SET title_i18n='{"en-US":"Edited later"}' WHERE id=${activityId}`;
    expect(await store.find(courseId, classId, id, "en-US")).toMatchObject({
      title: "Group task",
      status: "active",
    });
    expect(await store.find(courseId, "other", id)).toBeNull();
    expect((await store.currentGroups(id, [groups[0]])).map((g) => g.id)).toEqual(["a"]);
    await store.ensureGroups(id, [
      { id: "late", name: "Late", members: 1, accounts: ["late-1"] },
    ]);
    expect(await store.readRoom(id, "late")).toMatchObject({
      stage: "initial",
      messages: [],
    });
    await store.end(id);
    await store.ensureGroups(id, [
      { id: "too-late", name: "Late", members: 1, accounts: ["too-late"] },
    ]);
    expect(await store.readRoom(id, "too-late")).toBeNull();
    expect(await store.history(courseId, classId, "zh-CN")).toEqual([
      expect.objectContaining({ id, title: "小组任务", status: "ended" }),
    ]);
  });
  it("pins the selected question and refuses an unknown question id", async () => {
    await expect(
      store.start({ ...start(), questionId: "wrong" }),
    ).rejects.toMatchObject({ reasonCode: "live-published-question-required" });
    const id = await store.start({ ...start(), questionId: "q1" });
    expect(await store.find(courseId, classId, id, "en-US")).toMatchObject({
      questionId: "q1",
      brief: "Why?",
    });

  });
  it("rechecks membership if an active read races class end", async () => {
    const id = await store.start(start());
    const late = { id: "a", name: "A", members: 1, accounts: ["too-late"] };
    const handler = createLiveHandler({
      env: { ...env, UAIS_LEARNING_CHATROOM_GROUPS_MODE: "on" },
      authorize: async () => ({
        role: "student",
        account: "too-late",
        displayName: "Test",
        groups: [late],
        unassigned: [],
      }),
      store: () => ({
        ...store,
        currentGroups: async (sessionId, roster) => {
          await store.end(sessionId);
          return store.currentGroups(sessionId, roster);
        },
      }),
    });
    const response = await handler(
      new Request(
        "http://127.0.0.1/api/classroom/live?" +
          new URLSearchParams({
            courseId,
            classId,
            sessionId: id,
            groupId: "a",
          }),
      ),
    );
    expect(response.status).toBe(404);
    expect(await store.archivedGroups(id, "too-late")).toEqual([]);
  });
  it("archives participation through roster changes and never discloses an old room to its new members", async () => {
    const id = await store.start(start());
    await store.act(act(id, "message", { text: "A-only transcript" }));
    const moved = {
      ...groups[0],
      name: "Renamed while teaching",
      members: 2,
      accounts: ["a-2", "late"],
    };
    await store.currentGroups(id, [moved]);
    const [before] =
      await sql`SELECT xmin::text AS revision FROM uais_classroom_live_groups WHERE session_id=${id} AND group_id='a'`;
    await store.currentGroups(id, [moved]);
    const [after] =
      await sql`SELECT xmin::text AS revision FROM uais_classroom_live_groups WHERE session_id=${id} AND group_id='a'`;
    expect(after.revision).toBe(before.revision);
    await store.end(id, [
      { ...moved, members: 3, accounts: [...moved.accounts, "late-at-close"] },
    ]);
    const currentGroups = [
      {
        id: "a",
        name: "A different class grouping",
        members: 1,
        accounts: ["new-student"],
      },
    ];
    const view = async (
      account: string,
      groupId?: string,
      role: LiveAccess["role"] = "student",
    ) => {
      const handler = createLiveHandler({
        env: { ...env, UAIS_LEARNING_CHATROOM_GROUPS_MODE: "on" },
        authorize: async () => ({
          role,
          account,
          displayName: account,
          groups:
            role === "teacher"
              ? []
              : currentGroups.filter((g) => g.accounts.includes(account)),
          unassigned: [],
        }),
        store: () => store,
      });
      return handler(
        new Request(
          "http://127.0.0.1/api/classroom/live?" +
            new URLSearchParams({
              courseId,
              classId,
              sessionId: id,
              ...(groupId ? { groupId } : {}),
            }),
        ),
      );
    };
    for (const former of ["a-1", "late", "late-at-close"]) {
      const response = await view(former, "a");
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.group).toMatchObject({
        id: "a",
        name: "Renamed while teaching",
        messages: [{ text: "A-only transcript" }],
      });
      expect(JSON.stringify(body)).not.toContain("accounts");
      expect(body.groups.map((g: { id: string }) => g.id)).toEqual(["a"]);
      expect((await view(former, "b")).status).toBe(403);
    }
    expect((await view("new-student", "a")).status).toBe(404);
    expect(
      await store.history(courseId, classId, "en-US", "new-student"),
    ).toEqual([]);
    expect(
      (await store.history(courseId, classId, "en-US", "late")).map(
        (s) => s.id,
      ),
    ).toEqual([id]);
    const owner = await (await view(actor, undefined, "teacher")).json();
    expect(owner.groups.map((g: { id: string }) => g.id).sort()).toEqual([
      "a",
      "b",
    ]);
    expect((await (await view(actor, "b", "teacher")).json()).group.name).toBe(
      "B",
    );
  });
  it("preserves exactly-once evidence and ignores duplicate, late or paused host results", async () => {
    const id = await store.start(start());
    const tokens = await Promise.all([
      store.claimHost(id, "a", "initial", false),
      store.claimHost(id, "a", "initial", false),
    ]);
    const [token] = tokens.filter((t) => t !== null);
    expect(tokens.filter(Boolean)).toHaveLength(1);
    await store.finishHost(id, "a", "initial", token!, "What do you notice?");
    await store.finishHost(id, "a", "initial", token!, "Duplicate");
    const evidence = act(id, "advance", {
      stage: "initial",
      text: "Our first reasoning",
    });
    await Promise.all([store.act(evidence), store.act(evidence)]);
    await expect(
      store.act({ ...evidence, text: "changed" }),
    ).rejects.toMatchObject({ reasonCode: "live-idempotency-conflict" });
    await expect(
      store.act({ ...evidence, key: randomUUID() }),
    ).rejects.toMatchObject({ reasonCode: "live-stage-changed" });
    const late = await store.claimHost(id, "a", "revision", false);
    await store.act(act(id, "pause", { role: "teacher", actor }));
    await store.finishHost(id, "a", "revision", late!, "stale!");
    await store.act(act(id, "help"));
    await store.act(
      act(id, "message", {
        role: "teacher",
        actor,
        text: "Please look at this diagram",
      }),
    );
    await store.act(
      act(id, "advance", {
        role: "teacher",
        actor,
        stage: "revision",
        text: "Revised by the group",
      }),
    );
    await store.act(
      act(id, "advance", { stage: "conclusion", text: "Final result" }),
    );
    expect(await store.readRoom(id, "a")).toMatchObject({
      stage: "done",
      help: false,
      initial: evidence.text,
      revision: "Revised by the group",
      conclusion: "Final result",
    });
    expect(
      (await store.readRoom(id, "a"))?.messages.map((m) => m.text),
    ).toEqual([
      "What do you notice?",
      "Our first reasoning",
      "Please look at this diagram",
      "Revised by the group",
      "Final result",
    ]);
    expect((await store.readRoom(id, "b"))?.messages).toEqual([]);
    await store.end(id);
    await store.act(evidence);
    await expect(
      store.act(act(id, "message", { text: "Late!" })),
    ).rejects.toMatchObject({ reasonCode: "live-session-ended" });
  });
  it("bounds paid retries, recovers an abandoned lease, and removes live evidence at course purge", async () => {
    const id = await store.start(start());
    const one = await store.claimHost(id, "a", "initial", false);
    await store.finishHost(id, "a", "initial", one!, null);
    expect(await store.claimHost(id, "a", "initial", true)).toBeNull();
    await sql`UPDATE uais_classroom_live_groups SET next_retry_at=now()-interval '1 second' WHERE session_id=${id} AND group_id='a'`;
    expect(await store.claimHost(id, "a", "initial", false)).toBeNull();
    const two = await store.claimHost(id, "a", "initial", true);
    expect(two).toBeTruthy();
    await sql`UPDATE uais_classroom_live_groups SET claimed_at=now()-interval '100 seconds' WHERE session_id=${id} AND group_id='a'`;
    expect((await store.readRoom(id, "a"))?.hostStatus).toBe("failed");
    const three = await store.claimHost(id, "a", "initial", true);
    expect(three).toBeTruthy();
    await store.finishHost(id, "a", "initial", two!, "late response");
    await store.finishHost(id, "a", "initial", three!, null);
    await sql`UPDATE uais_classroom_live_groups SET next_retry_at=now()-interval '1 second' WHERE session_id=${id} AND group_id='a'`;
    expect(await store.claimHost(id, "a", "initial", true)).toBeNull();
    let now = new Date("2026-04-01T00:00:00Z");
    const retention = createClassroomRecordRetentionStore({
      env,
      now: () => now,
    });
    const owner = { courseId, teacherAccount: actor };
    const closed = await retention.close(owner);
    expect(closed.counts.classroomSessions).toBe(1);
    expect((await store.find(courseId, classId, id))?.status).toBe("ended");
    await expect(store.start(start())).rejects.toMatchObject({
      reasonCode: "course-records-closed",
    });
    now = new Date("2027-04-01T00:00:00Z");
    const preview = await retention.read(owner);
    const purged = await retention.purge({
      ...owner,
      confirmationDigest: preview.confirmationDigest,
    });
    expect(purged.counts.classroomSessions).toBe(0);
    expect(await store.readRoom(id, "a")).toBeNull();
    expect(await store.history(courseId, classId, "en-US")).toEqual([]);
  });
});
