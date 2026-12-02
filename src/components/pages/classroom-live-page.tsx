"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppPreferences } from "@/components/providers/app-preferences";
import { useSessionUser } from "@/components/providers/session-user";
import type { Locale } from "@/i18n/copy";
import type {
  LiveRoom,
  LiveSession,
  LiveStage,
} from "@/lib/classroom-live/domain";
import {
  createLearningReturnPath,
  createLoginHandoffHref,
} from "@/lib/auth/login-return-path";
import {
  liveClassHref,
  liveReadUrl,
  useClassroomLive,
  type ClassroomScope,
} from "./use-classroom-live";

const panel =
  "min-w-0 space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6";
const button =
  "inline-flex min-h-11 items-center justify-center rounded-full border border-[var(--border)] px-4 py-2 text-sm font-semibold disabled:opacity-50";
const primary = button + " bg-[var(--accent)] text-white";
const input =
  "w-full rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 text-base";
const stages = {
  initial: [
    "本组初步判断",
    "Initial group reasoning",
    "提交初步判断",
    "Submit initial reasoning",
  ],
  revision: ["本组修订", "Group revision", "提交修订", "Submit revision"],
  conclusion: [
    "本组结论",
    "Group conclusion",
    "提交小组结论",
    "Submit group conclusion",
  ],
} as const;

function ClassHistory({
  scope,
  locale,
}: {
  scope: ClassroomScope;
  locale: Locale;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] =
    useState<Pick<LiveSession, "id" | "title" | "status">[]>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const zh = locale === "zh-CN";
  const { courseId, classId } = scope;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch(liveReadUrl({ courseId, classId }, locale) + "&history=1", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const body = await r.json();
        if (!controller.signal.aborted) {
          setRows(body.sessions);
          setError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [courseId, classId, locale, open, retry]);
  return (
    <details
      className={panel}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">
        {zh ? "本班课堂记录" : "Class history"}
      </summary>
      {error ? (
        <button className={button} onClick={() => setRetry((n) => n + 1)}>
          {zh ? "重试读取记录" : "Retry history"}
        </button>
      ) : !rows ? (
        <p>{zh ? "正在读取…" : "Loading…"}</p>
      ) : !rows.length ? (
        <p>{zh ? "暂无课堂记录。" : "No classes recorded yet."}</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row.id}>
              <Link
                className="inline-block py-2 underline"
                href={liveClassHref({ courseId, classId, sessionId: row.id })}
              >
                {row.title}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

export function ClassroomLivePage({ scope }: { scope: ClassroomScope }) {
  const { locale } = useAppPreferences();
  const zh = locale === "zh-CN";
  const { data, status, refresh } = useClassroomLive(scope, locale);
  const session = data?.session;
  const reading = data?.reading;
  const singleGroup =
    !scope.groupId &&
    data?.groupsEnabled &&
    data.role === "student" &&
    data.groups.length === 1
      ? data.groups[0]
      : null;
  const entrance = session
    ? liveClassHref({ ...scope, sessionId: session.id, groupId: undefined })
    : "/courses";
  return (
    <main className="mx-auto max-w-3xl space-y-4 text-[var(--foreground)]">
      <header className={panel}>
        <h1 className="break-words text-2xl font-semibold">
          {reading?.title ??
            session?.title ??
            (zh ? "小组课堂" : "Group classroom")}
        </h1>
        {session && (
          <>
            <p className="text-sm text-[var(--muted)]">
              {reading?.lessonTitle ?? session.lessonTitle} · V{session.version}
            </p>
            <p className="whitespace-pre-wrap break-words leading-7">
              {reading?.brief ?? session.brief}
            </p>
            {reading && (
              <details className="text-sm text-[var(--muted)]">
                <summary className="w-fit cursor-pointer py-1 underline">
                  {zh ? "查看英文译文" : "View Chinese translation"}
                </summary>
                <div lang={zh ? "en" : "zh-CN"} className="mt-2 space-y-2">
                  {reading.translation.map((text, index) => (
                    <p
                      key={index}
                      className="whitespace-pre-wrap break-words leading-6"
                    >
                      {text}
                    </p>
                  ))}
                </div>
              </details>
            )}
            {session.status === "ended" && (
              <p role="status">
                {zh
                  ? "本次课堂已结束，可以回看讨论和已提交的成果。"
                  : "Class has ended. Discussion and group work are available to review."}
              </p>
            )}
            {session.status === "ended" && scope.sessionId && (
              <Link
                className={button}
                href={liveClassHref({
                  courseId: scope.courseId,
                  classId: scope.classId,
                })}
              >
                {zh ? "查看本班当前课堂" : "Open current class"}
              </Link>
            )}
            {data?.role === "student" ? (
              <Link className={button} href={createLearningReturnPath(session)}>
                {zh ? "返回个人任务" : "Return to individual task"}
              </Link>
            ) : (
              <Link
                className={button}
                href={
                  "/teaching?" +
                  new URLSearchParams({
                    courseId: scope.courseId,
                    classId: scope.classId,
                    ...(session.status === "ended"
                      ? { sessionId: session.id }
                      : {}),
                  })
                }
              >
                {zh ? "返回教学工作台" : "Return to teaching workspace"}
              </Link>
            )}
          </>
        )}
      </header>
      {!scope.courseId || !scope.classId ? (
        <p role="alert">
          {zh
            ? "请从班级课程进入课堂。"
            : "Open the classroom from your course."}{" "}
          <Link href="/courses" className="underline">
            {zh ? "课程广场" : "Courses"}
          </Link>
        </p>
      ) : status ? (
        <div role="alert" className={panel}>
          <p>
            {status === 401
              ? zh
                ? "请重新登录以继续。"
                : "Sign in again to continue."
              : status === 403 || status === 404
                ? zh
                  ? "你无法进入这个小组。请回到班级检查分组。"
                  : "This group is unavailable to you. Check your class assignment."
                : zh
                  ? "暂时无法同步，请检查网络并重试。"
                  : "Sync paused. Check your connection and retry."}
          </p>
          {status === 401 ? (
            <Link
              className={button}
              href={createLoginHandoffHref(liveClassHref(scope))}
            >
              {zh ? "登录并返回" : "Sign in and return"}
            </Link>
          ) : (
            <button className={button} onClick={refresh}>
              {zh ? "重新同步" : "Retry sync"}
            </button>
          )}
          {scope.groupId && (
            <Link
              className={button}
              href={liveClassHref({ ...scope, groupId: undefined })}
            >
              {zh ? "返回班级" : "Return to class"}
            </Link>
          )}
        </div>
      ) : !data ? (
        <p role="status">{zh ? "正在连接课堂…" : "Connecting to the class…"}</p>
      ) : !session ? (
        <p className={panel}>
          {zh
            ? "教师尚未开启课堂。开始后，这里会自动更新。"
            : "Your teacher has not started class. This page will update automatically."}
        </p>
      ) : null}
      {session &&
        data &&
        (!status || status >= 500) &&
        (!data.groupsEnabled ? (
          <p className={panel}>
            {zh
              ? "小组房间尚未开启，请告诉教师。你仍可以完成个人任务。"
              : "Group rooms are switched off. Tell your teacher; your individual task is available."}
          </p>
        ) : data.group ? (
          <GroupRoom
            key={session.id + data.group.id}
            session={session}
            group={data.group}
            role={data.role}
            locale={locale}
            refresh={refresh}
          />
        ) : scope.groupId ? (
          <p className={panel}>
            {zh ? "这个小组暂时无法进入。" : "This group is unavailable."}{" "}
            <Link href={entrance} className="underline">
              {zh ? "重新选择小组" : "Choose a group"}
            </Link>
          </p>
        ) : singleGroup ? (
          <AssignedRoom
            key={session.id + singleGroup.id}
            scope={{ ...scope, sessionId: session.id, groupId: singleGroup.id }}
            locale={locale}
          />
        ) : (
          <section className={panel}>
            <h2 className="text-lg font-semibold">{zh ? "小组" : "Groups"}</h2>
            {data.groups.length ? (
              <ul className="flex flex-wrap gap-2">
                {data.groups.map((group) => (
                  <li key={group.id}>
                    <Link
                      className={button}
                      href={liveClassHref({
                        ...scope,
                        sessionId: session.id,
                        groupId: group.id,
                      })}
                    >
                      {group.name}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p role="status">
                {zh
                  ? "尚未分组。请教师把你分配到本班小组，分配后这里会自动更新。"
                  : "You have no group yet. Ask your teacher to assign you; this page will update."}
              </p>
            )}
          </section>
        ))}
      {scope.courseId && scope.classId && data && (
        <ClassHistory scope={scope} locale={locale} />
      )}
    </main>
  );
}

function AssignedRoom({
  scope,
  locale,
}: {
  scope: ClassroomScope;
  locale: Locale;
}) {
  const { data, status, refresh } = useClassroomLive(scope, locale);
  if (!data?.session || !data.group)
    return (
      <div className={panel}>
        {status ? (
          <button className={button} onClick={refresh}>
            {locale === "zh-CN" ? "重试进入小组" : "Retry group"}
          </button>
        ) : (
          <p>
            {locale === "zh-CN" ? "正在进入你的小组…" : "Opening your group…"}
          </p>
        )}
      </div>
    );
  return (
    <GroupRoom
      session={data.session}
      group={data.group}
      role={data.role}
      locale={locale}
      refresh={refresh}
    />
  );
}

type Action = "host" | "message" | "help" | "advance" | "pause" | "resume";
function GroupRoom({
  session,
  group,
  role,
  locale,
  refresh,
}: {
  session: LiveSession;
  group: LiveRoom;
  role: "student" | "teacher";
  locale: Locale;
  refresh: () => Promise<void>;
}) {
  const zh = locale === "zh-CN";
  const writable = session.status === "active";
  const account = useSessionUser()?.account;
  const [message, setMessage] = useState("");
  const [draft, setDraft] = useState<{ stage: LiveStage; text: string }>({
    stage: group.stage,
    text: "",
  });
  const [error, setError] = useState("");
  const [hostErrorStage, setHostErrorStage] = useState<LiveStage>();
  const hostError =
    hostErrorStage === group.stage && group.hostStatus !== "ready";
  const [busy, setBusy] = useState<Action | null>(null);
  const inflight = useRef(new Set<string>());
  const retries = useRef(new Map<string, string>());
  const autoAttempt = useRef("");
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const activeStage = group.stage;
  const stageLabels = activeStage === "done" ? undefined : stages[activeStage];
  const stageText = draft.stage === activeStage ? draft.text : "";
  const hostInProgress = group.hostStatus === "running";

  const send = useCallback(
    async (action: Action, text?: string, retry = false) => {
      const kind = action === "host" ? "host-" + activeStage : "participant";
      if (inflight.current.has(kind)) return;
      inflight.current.add(kind);
      if (action === "host") setHostErrorStage(undefined);
      else setError("");
      if (action !== "host") setBusy(action);
      const payload = {
        courseId: session.courseId,
        classId: session.classId,
        sessionId: session.id,
        groupId: group.id,
        action,
        lang: locale,
        ...(action === "host" || action === "advance"
          ? { stage: activeStage }
          : {}),
        ...(text ? { text } : {}),
        ...(retry ? { retry: true } : {}),
      };
      const fingerprint = JSON.stringify(payload);
      const id = retries.current.get(fingerprint) ?? crypto.randomUUID();
      retries.current.set(fingerprint, id);
      try {
        const response = await fetch("/api/classroom/live", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": id,
          },
          body: JSON.stringify(payload),
        });
        if (!response.ok) throw response.status;
        retries.current.delete(fingerprint);
        if (!alive.current) return;
        if (action === "message")
          setMessage((value) => (value.trim() === text ? "" : value));
        if (action === "advance")
          setDraft((prior) =>
            prior.stage === activeStage && prior.text.trim() === text
              ? { stage: activeStage, text: "" }
              : prior,
          );
      } catch (failure) {
        if (!alive.current) return;
        if (action === "host") setHostErrorStage(activeStage);
        else
          setError(
            failure === 409
              ? zh
                ? "课堂状态已更新。请核对组内成果，保留的文字可重新使用。"
                : "Class state changed. Check the group work before reusing your text."
              : zh
                ? "操作未确认，请检查网络，重试前核对小组记录。"
                : "Action unconfirmed. Check your connection and the group record before retrying.",
          );
      } finally {
        if (alive.current) await refresh();
        inflight.current.delete(kind);
        if (alive.current && action !== "host") setBusy(null);
      }
    },
    [
      activeStage,
      group.id,
      locale,
      refresh,
      session.classId,
      session.courseId,
      session.id,
      zh,
    ],
  );

  useEffect(() => {
    const key = session.id + group.id + activeStage;
    if (
      !writable ||
      group.paused ||
      activeStage === "done" ||
      group.hostStatus !== "pending" ||
      autoAttempt.current === key
    )
      return;
    autoAttempt.current = key;
    void send("host");
  }, [
    activeStage,
    group.hostStatus,
    group.id,
    group.paused,
    send,
    session.id,
    writable,
  ]);

  // Only the signed-in learner on this tab can recover their unsent text. A
  // submitted group answer always comes from the server and is visible to peers.
  const localKey = account
    ? ["uais-live", account, session.id, group.id, activeStage].join("/")
    : null;
  const draftRef = useRef<{ key: string; text: string } | null>(null);
  useEffect(() => {
    if (!localKey) return;
    try {
      const saved = sessionStorage.getItem(localKey);
      if (saved) {
        const timer = window.setTimeout(
          () =>
            setDraft((prior) =>
              prior.stage === activeStage && prior.text
                ? prior
                : { stage: activeStage, text: saved },
            ),
          0,
        );
        return () => window.clearTimeout(timer);
      }
    } catch {
      /* Browser storage may be disabled. */
    }
  }, [activeStage, localKey]);
  function editDraft(text: string) {
    setDraft({ stage: activeStage, text });
    if (!localKey) return;
    draftRef.current = { key: localKey, text };
    try {
      if (text) sessionStorage.setItem(localKey, text);
      else sessionStorage.removeItem(localKey);
    } catch {
      /* Current-tab state remains available. */
    }
  }
  function submitStage() {
    if (!stageText.trim() || !writable) return;
    void send("advance", stageText.trim());
  }
  useEffect(() => {
    const previous = draftRef.current;
    if (!previous || previous.key === localKey) return;
    const previousStage = previous.key.split("/").at(-1);
    if (
      previousStage === "initial" ||
      previousStage === "revision" ||
      previousStage === "conclusion"
    ) {
      if (group[previousStage] === previous.text.trim()) {
        try {
          sessionStorage.removeItem(previous.key);
        } catch {
          /* Storage unavailable. */
        }
      }
    }
  }, [group, localKey]);

  return (
    <>
      <section
        className={panel}
        aria-label={zh ? "本组讨论" : "Group discussion"}
      >
        <h2 className="text-xl font-semibold">{group.name}</h2>
        <p className="text-sm" role="status">
          {group.paused
            ? zh
              ? "教师已暂停 AI 主持，可继续组内讨论。"
              : "Teacher paused AI hosting. Group discussion stays open."
            : group.hostStatus === "failed" || hostError
              ? zh
                ? "AI 主持暂时不可用，可继续讨论与提交。"
                : "AI host unavailable. You can discuss and submit group work."
              : hostInProgress
                ? zh
                  ? "数学助教正在准备提示…"
                  : "Math TA is preparing a prompt…"
                : group.hostStatus === "pending" &&
                    activeStage !== "done" &&
                    writable
                  ? zh
                    ? "等待数学助教提示…"
                    : "Waiting for the Math TA…"
                  : ""}
        </p>
        {writable &&
          !group.paused &&
          activeStage !== "done" &&
          (group.hostStatus === "failed" || hostError) && (
            <button
              className={button}
              onClick={() => void send("host", undefined, true)}
            >
              {zh ? "重试 AI 主持" : "Retry AI host"}
            </button>
          )}
        <ol
          className="max-h-[55dvh] space-y-3 overflow-y-auto"
          aria-label={zh ? "讨论记录" : "Discussion history"}
        >
          {group.messages.map((item) => (
            <li
              key={item.id}
              className="rounded-xl bg-[var(--surface-elevated)] p-3"
            >
              <p className="text-xs font-semibold text-[var(--muted)]">
                {item.role === "assistant"
                  ? zh
                    ? "数学助教 · AI"
                    : "Math TA · AI"
                  : item.role === "teacher"
                    ? (zh ? "教师 · " : "Teacher · ") + item.author
                    : item.author}
              </p>
              <p className="mt-1 whitespace-pre-wrap break-words">
                {item.text}
              </p>
            </li>
          ))}
        </ol>
        {writable && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (message.trim()) void send("message", message.trim());
            }}
          >
            <label className="block font-medium">
              {zh ? "小组发言" : "Group message"}
              <textarea
                className={input}
                rows={2}
                maxLength={4000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </label>
            <button
              className={button}
              disabled={!message.trim() || busy !== null}
            >
              {zh ? "发送发言" : "Send message"}
            </button>
          </form>
        )}
        {writable && role === "student" && (
          <button
            className={button}
            disabled={group.help || busy !== null}
            onClick={() => void send("help")}
          >
            {group.help
              ? zh
                ? "已向教师求助"
                : "Help requested"
              : zh
                ? "向教师求助"
                : "Ask teacher for help"}
          </button>
        )}
        {writable && role === "teacher" && (
          <button
            className={button}
            disabled={busy !== null}
            onClick={() => void send(group.paused ? "resume" : "pause")}
          >
            {group.paused
              ? zh
                ? "恢复 AI 主持"
                : "Resume AI host"
              : zh
                ? "暂停 AI 主持"
                : "Pause AI host"}
          </button>
        )}
      </section>
      <section className={panel} aria-label={zh ? "小组成果" : "Group work"}>
        <h2 className="text-xl font-semibold">
          {zh ? "小组成果" : "Group work"}
        </h2>
        {(["initial", "revision", "conclusion"] as const).map(
          (stage) =>
            group[stage] && (
              <div key={stage}>
                <h3 className="font-semibold">{stages[stage][zh ? 0 : 1]}</h3>
                <p className="whitespace-pre-wrap break-words">
                  {group[stage]}
                </p>
              </div>
            ),
        )}
        {writable && role === "student" && stageLabels && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              submitStage();
            }}
          >
            <label className="block font-semibold">
              {stageLabels[zh ? 0 : 1]}
              <textarea
                className={input}
                rows={4}
                value={stageText}
                maxLength={4000}
                onChange={(e) => editDraft(e.target.value)}
              />
            </label>
            <button
              className={primary}
              disabled={!stageText.trim() || busy !== null}
            >
              {stageLabels[zh ? 2 : 3]}
            </button>
          </form>
        )}
        {writable && role === "teacher" && stageLabels && (
          <p>
            {zh ? "学生当前正在填写" : "Students are working on"} ·{" "}
            {stageLabels[zh ? 0 : 1]}
          </p>
        )}
        {activeStage === "done" && (
          <p role="status">
            {zh ? "本组已经提交结论。" : "Your group submitted its conclusion."}
          </p>
        )}
        {draft.text &&
          draft.stage !== activeStage &&
          draft.stage !== "done" &&
          group[draft.stage] !== draft.text.trim() && (
            <p className="whitespace-pre-wrap break-words">
              {zh ? "你在上一阶段保留的文字" : "Your previous stage draft"} ·{" "}
              {draft.text}
            </p>
          )}
      </section>
      {error && (
        <p role="alert" className={panel}>
          {error}
        </p>
      )}
    </>
  );
}
