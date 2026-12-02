// Explicit, billable rehearsal. Never invoked by npm test or the browser fixture.
// Use an isolated migrated loopback database named uais_classroom_live_test with
// its isolated-uais-db-test guard. --check-only validates setup without reading
// credentials or contacting a provider. --live-deepseek-60 requires a fresh run
// receipt and authorization for the 60 synthetic turns it represents.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import JSZip from "jszip";
import postgres from "postgres";
import { createClassroomLessonStore } from "../src/lib/classroom-lessons/store";
import { createLiveHandler } from "../src/lib/classroom-live/handler";
import { createUaisAppSessionCookie } from "../src/lib/server/uais-app-session";
import { createUaisTeacherAuthSessionCookieHeader } from "../src/lib/server/teacher-auth-session";
import { resetUaisCoreDatabasePoolForTesting } from "../src/lib/db/core-database";
import type { LiveRoom, LiveView } from "../src/lib/classroom-live/domain";

type Case = { lesson: number; group: number; stage: string };
type Call = Case & {
  status?: number;
  elapsedMs?: number;
  error?: string;
  model?: string;
  tokens?: number;
};
const scope = new AsyncLocalStorage<Case>();
const cases = [
  {
    file: "01-natural-numbers",
    question: "cycle-model",
    initial: [
      "每个数都有下一个，看起来和自然数一样。",
      "循环没有终止符号，所以也没有最大值。",
      "T 可以给每个点唯一一个后继，我们想知道这是否就足够。",
      "零出现在圆环上，我们以为它仍然可以是第一个。",
      "画三个箭头能一直走，和自然数没什么差别。",
    ],
    revision: [
      "同伴指出 T(2)=0 会返回起点。我们要检查自然数里零能否作为后继。",
      "我们把可无限次行走和遇到无限多个不同对象分开，圆上只有三个点。",
      "本例恰好是单射，不能用它不单射反驳；应检查零不是后继的条件。",
    ],
    conclusion:
      "T(2)=0 违反零不是任何自然数后继的条件；无限次绕圈不产生无限多个不同自然数。",
  },
  {
    file: "02-induction",
    question: "proof-direction",
    initial: [
      "既然可以从后面的式子减回前面，我们认为这等价于推出后面的命题。",
      "我们觉得基例可以把逆向箭头倒过来。",
      "P(0) 是真，逆向每次都能走通，所以每个 n 也许都真。",
      "我们只检查了减法的每一步是否正确，还没有弄清箭头。",
      "如果 P(k+1) 推出 P(k)，怎样从 P(0) 出发？",
    ],
    revision: [
      "同伴指出从已知 P(0) 无法沿 P(k+1) 到 P(k) 的方向向前。我们想试 P(n) 表示 n=0。",
      "逆向蕴含和基例可以同时为真，后继处可能为假。取集合 {0} 检查。",
      "我们区分了能从结论倒推条件与能在归纳假设下证明下一步。",
    ],
    conclusion:
      "需要 P(k) 推出 P(k+1)。取 P(n) 为 n=0，基例成立且所有逆向蕴含真，P(1) 却假。",
  },
];
async function keyFromApprovedDocument() {
  const zip = await JSZip.loadAsync(
    await readFile(resolve("All API Keys.docx")),
  );
  const xml = await zip.file("word/document.xml")?.async("string");
  const ps = [
    ...(xml ?? "").matchAll(/<w:p(?:\s[^>]*|)>([\s\S]*?)<\/w:p>/g),
  ].map((p) =>
    [...p[1].matchAll(/<w:t(?:\s[^>]*|)>([\s\S]*?)<\/w:t>/g)]
      .map((t) => t[1])
      .join(""),
  );
  const matches = new Set<string>();
  for (const [i, p] of ps.entries())
    if (/deepseek/i.test(p)) {
      const same = p.match(/\bsk-[A-Za-z0-9_-]{20,}/);
      const next = ps[i + 1]?.match(/^\s*(sk-[A-Za-z0-9_-]{20,})\s*$/);
      if (same || next) matches.add(same?.[0] ?? next![1]);
    }
  if (matches.size !== 1)
    throw new Error("deepseek-credential-not-unambiguous");
  return [...matches][0];
}

async function main() {
  const live = process.argv.includes("--live-deepseek-60");
  assert(
    live !== process.argv.includes("--check-only"),
    "choose exactly one rehearsal mode",
  );
  const tag = process.argv.find((p) => p.startsWith("--receipt="))?.slice(10);
  assert(
    tag && /^[a-zA-Z0-9-]{1,80}$/.test(tag),
    "explicit receipt name required",
  );
  const url = process.env.UAIS_CLASSROOM_LIVE_TEST_URL;
  assert(
    url &&
      new URL(url).hostname === "127.0.0.1" &&
      new URL(url).pathname === "/uais_classroom_live_test",
    "isolated target required",
  );
  const sql = postgres(url, { prepare: false, max: 1 });
  const originalFetch = globalThis.fetch;
  const calls: Call[] = [];
  const results: Record<string, unknown>[] = [];
  const dir = resolve(".scratch", "classroom-deepseek", tag);
  const run = async () => {
    assert.equal(
      (
        await sql`SELECT 1 FROM uais_environment_guard WHERE environment='isolated-uais-db-test' AND enabled`
      ).length,
      1,
    );
    mkdirSync(resolve(".scratch", "classroom-deepseek"), { recursive: true });
    mkdirSync(dir, { mode: 0o700 }); // Never resume a paid run implicitly.
    const env: Record<string, string> = {
      UAIS_CORE_DATABASE_URL: url,
      UAIS_TEACHING_COURSE_MANAGEMENT_BACKEND: "postgres",
      UAIS_LEARNING_CHATROOM_GROUPS_MODE: "on",
      UAIS_TEACHER_AUTH_PROVIDER: "database-account-cookie",
      UAIS_APP_SESSION_SIGNING_SECRET: randomBytes(36).toString("base64url"),
      UAIS_TEACHER_AUTH_SESSION_SIGNING_SECRET:
        randomBytes(36).toString("base64url"),
    };
    const classId = "synthetic-class",
      courseId = "synthetic-" + randomUUID(),
      owner = "synthetic-teacher";
    const now = new Date().toISOString(),
      envelope = {
        storagePolicy: "local-json-teaching-course-management",
        storageWritePolicy: "atomic-json-file-replace",
        responsibleSession: "S12",
        redaction: {
          secrets: "omitted",
          localFiles: "omitted",
          assets: "ids-only",
        },
        createdAt: now,
        updatedAt: now,
      };
    const groups = Array.from({ length: 10 }, (_, i) => ({
      groupId: "team-" + i,
      groupName: "演练组" + i,
      classId,
      courseId,
      ownerTeacherId: owner,
      members: Array.from({ length: 3 }, (_, j) => ({
        studentId: "synthetic-" + i + "-" + j,
        studentDisplayName: "测试学生" + i + "-" + j,
        addedAt: now,
      })),
      ...envelope,
    }));
    const memberships = groups.flatMap((g) =>
      g.members.map((m) => ({
        ...m,
        courseId,
        classId,
        invitationCode: "15263748",
        membershipId: "m-" + m.studentId,
        membershipStatus: "approved",
        approvedAt: now,
        approvedByTeacherId: owner,
        joinedAt: now,
        ...envelope,
      })),
    );
    const snapshot = {
      schemaVersion: "uais-teaching-course-management-v1",
      updatedAt: now,
      courses: [
        {
          courseId,
          ownerTeacherId: owner,
          courseName: "合成数学课堂",
          instructor: owner,
          unit: "测试",
          department: "测试",
          semester: "试课",
          status: "draft",
          students: 30,
          ...envelope,
        },
      ],
      classes: [
        {
          classId,
          courseId,
          ownerTeacherId: owner,
          className: "合成班",
          students: 30,
          semester: "试课",
          invitationCode: "15263748",
          joinUrl: "/courses?invite=15263748",
          ...envelope,
        },
      ],
      memberships,
      learningGroups: groups,
      auditEvents: [],
    };
    await sql`INSERT INTO uais_users(account,role,display_name,status) VALUES(${owner},'teacher','Synthetic teacher','active')`;
    await sql`INSERT INTO uais_teaching_course_management_snapshots(snapshot_key,database,revision,updated_at) VALUES(${courseId},${JSON.stringify(snapshot)}::text::jsonb,'synthetic-v1',now())`;
    const cookie = (account: string, teacher = false) =>
      createUaisAppSessionCookie(
        {
          account,
          role: teacher ? "teacher" : "student",
          department: "演练",
          displayName: account,
        },
        { env, sessionId: randomUUID() },
      ) +
      (teacher
        ? "; " +
          createUaisTeacherAuthSessionCookieHeader({
            secret: env.UAIS_TEACHER_AUTH_SESSION_SIGNING_SECRET,
            claims: {
              sessionId: randomUUID(),
              actorId: owner,
              role: "teacher",
              authenticatedAt: now,
              expiresAt: new Date(Date.now() + 3600000).toISOString(),
            },
          })
        : "");
    const teacher = cookie(owner, true),
      students = groups.map((g) => g.members.map((m) => cookie(m.studentId)));
    const catalog = createClassroomLessonStore({ env });
    const handler = createLiveHandler({ env });
    const request = async (
      c: string,
      body: Record<string, string | boolean>,
      get = false,
      expected = 200,
    ) => {
      const base = "http://127.0.0.1/api/classroom/live",
        input = { courseId, classId, lang: "zh-CN", ...body };
      const req = get
        ? new Request(
            base + "?" + new URLSearchParams(input as Record<string, string>),
            { headers: { cookie: c } },
          )
        : new Request(base, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "http://127.0.0.1",
              cookie: c,
              "idempotency-key": randomUUID(),
            },
            body: JSON.stringify(input),
          });
      const response = await handler(req);
      const data = await response.json();
      if (response.status !== expected)
        throw new Error(
          "handler-" +
            (body.action ?? "read") +
            "-" +
            response.status +
            "-" +
            (data.reasonCode ?? "unknown"),
        );
      return data;
    };
    const choices = [];
    for (const lesson of cases) {
      const pack = JSON.parse(
        await readFile(
          resolve("data/classroom-lessons", lesson.file + ".json"),
          "utf8",
        ),
      );
      pack.teacherGuide.notes += " PRIVATE-REHEARSAL-GUIDE";
      const { lessonKey } = await catalog.importPackage({
        courseId,
        courseTitle: "合成数学课堂",
        teacherAccount: owner,
        package: pack,
        idempotencyKey: randomUUID(),
      });
      const pub = await catalog.publish({
        courseId,
        teacherAccount: owner,
        lessonKey,
        expectedRevision: 1,
        targetClasses: [{ externalId: classId, name: "合成班" }],
        taskIds: [pack.tasks[0].id],
        idempotencyKey: randomUUID(),
      });
      choices.push({
        lessonKey,
        activityId: pub.activityIds[0],
        questionId: lesson.question,
      });
    }
    assert.equal(
      (await request(teacher, { choices: "1" }, true)).choices.length,
      2,
    );
    // Only the real adapter may spend one request in each allowed stage/group.
    // Persist the reservation before fetch; retries or redirects cannot add calls.
    globalThis.fetch = async (input, init) => {
      const ctx = scope.getStore();
      if (
        !live ||
        !ctx ||
        String(input) !== "https://api.deepseek.com/chat/completions" ||
        init?.method !== "POST" ||
        calls.length >= 60 ||
        calls.some(
          (c) =>
            c.lesson === ctx.lesson &&
            c.group === ctx.group &&
            c.stage === ctx.stage,
        )
      )
        throw Error("provider-request-blocked");
      const payload = JSON.parse(String(init.body)),
        prompt = JSON.stringify(payload.messages);
      if (
        prompt.includes("PRIVATE-REHEARSAL-GUIDE") ||
        /synthetic-\d+-\d+/.test(prompt) ||
        [...prompt.matchAll(/SYN-G(\d\d)/g)].some(
          (m) => Number(m[1]) !== ctx.group,
        )
      )
        throw Error("prompt-scope-check-failed");
      const call: Call = { ...ctx, model: payload.model };
      calls.push(call);
      appendFileSync(
        resolve(dir, "dispatch.jsonl"),
        JSON.stringify(call) + "\n",
        { mode: 0o600 },
      );
      const started = performance.now();
      try {
        const r = await originalFetch(input, { ...init, redirect: "error" });
        call.status = r.status;
        const json = await r
          .clone()
          .json()
          .catch(() => null);
        if (json?.usage?.total_tokens) call.tokens = json.usage.total_tokens;
        return r;
      } catch (e) {
        call.error =
          e instanceof Error && /Timeout|Abort/.test(e.name)
            ? "timeout"
            : "network";
        throw e;
      } finally {
        call.elapsedMs = Math.round(performance.now() - started);
      }
    };
    if (live) env.DEEPSEEK_API_KEY = await keyFromApprovedDocument();
    for (const [lessonIndex, spec] of cases.entries()) {
      const start = await request(teacher, {
        action: "start",
        ...choices[lessonIndex],
      });
      const base = { sessionId: String(start.id) };
      const sessionView = (await request(teacher, base, true)) as LiveView;
      assert(
        sessionView.session && sessionView.groups.length === 10,
        "ten group session required",
      );
      assert.equal(sessionView.session.questionId, spec.question);
      assert(
        sessionView.session.brief.includes(
          lessonIndex === 0 ? "循环" : "P(k+1)",
        ),
        "public question required",
      );
      for (const stage of ["initial", "revision", "conclusion"] as const) {
        await Promise.all(
          groups.map(async (g, i) => {
            const room = { ...base, groupId: g.groupId },
              groupCookies = students[i];
            if (stage === "initial")
              await request(groupCookies[0], {
                ...room,
                action: "message",
                text:
                  "SYN-G" +
                  String(i).padStart(2, "0") +
                  "：我们先写出判断，请同伴检验。",
              });
            if (live)
              await scope.run(
                { lesson: lessonIndex + 1, group: i, stage },
                () =>
                  Promise.all(
                    [0, 1].map((j) =>
                      request(groupCookies[j], {
                        ...room,
                        action: "host",
                        stage,
                      }),
                    ),
                  ),
              );
            const extract = async (c: string) =>
              ((await request(c, room, true)) as LiveView).group as LiveRoom;
            const a = await extract(groupCookies[0]),
              b = await extract(groupCookies[1]);
            assert.deepEqual(a.messages, b.messages);
            assert(
              !a.messages.some(
                (m) =>
                  m.text.includes("PRIVATE-REHEARSAL-GUIDE") ||
                  [...m.text.matchAll(/SYN-G(\d\d)/g)].some(
                    (x) => Number(x[1]) !== i,
                  ),
              ),
            );
            if (stage === "initial")
              await request(students[(i + 1) % 10][0], room, true, 403);
            const last = a.messages.at(-1);
            if (live)
              results.push({
                lesson: lessonIndex + 1,
                group: i,
                stage,
                status: a.hostStatus,
                assistant: last?.role === "assistant" ? last.text : null,
                initial: a.initial,
                revision: a.revision,
                secondMemberReadback: true,
              });
            const material =
              stage === "initial"
                ? spec.initial[i % spec.initial.length]
                : stage === "revision"
                  ? spec.revision[i % spec.revision.length]
                  : spec.conclusion;
            await request(
              groupCookies[
                stage === "initial" ? 0 : stage === "revision" ? 1 : 2
              ],
              { ...room, action: "advance", stage, text: material },
            );
          }),
        );
        writeFileSync(
          resolve(dir, "results.json"),
          JSON.stringify(
            { mode: live ? "real" : "check-only", calls, results },
            null,
            2,
          ),
          { mode: 0o600 },
        );
        console.log(
          "lesson",
          lessonIndex + 1,
          "stage",
          stage,
          "real requests",
          calls.length,
          "ready",
          results.filter((r) => r.status === "ready").length,
        );
        if (
          calls.some(
            (c) => c.status === 401 || c.status === 403 || c.status === 402,
          )
        )
          throw Error("provider-account-refused");
      }
      const teacherEnd = (await request(teacher, base, true)) as LiveView;
      assert.equal(
        teacherEnd.groups.filter((g) => g.stage === "done").length,
        10,
      );
      await request(teacher, { ...base, action: "end" });
      for (const [i, g] of groups.entries()) {
        const view = (await request(
          students[i][2],
          { ...base, groupId: g.groupId },
          true,
        )) as LiveView;
        assert.equal(view.group?.conclusion, spec.conclusion);
        assert.equal(view.session?.status, "ended");
      }
    }
    assert.equal(calls.length, live ? 60 : 0);
    console.log(
      "completed",
      live ? "real" : "preflight",
      "requests",
      calls.length,
      "receipt",
      dir,
    );
  };
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    await resetUaisCoreDatabasePoolForTesting();
    await sql.end();
  }
}
main().catch((e) => {
  console.error(
    "Rehearsal stopped:",
    e instanceof Error && /^[a-zA-Z0-9 .,/_-]{1,160}$/.test(e.message)
      ? e.message
      : "redacted failure",
  );
  process.exitCode = 1;
});
