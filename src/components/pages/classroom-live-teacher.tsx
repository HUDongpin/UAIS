"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  LiveChoice,
  LiveGroup,
  LiveSession,
} from "@/lib/classroom-live/domain";
import { liveClassHref, useClassroomLive } from "./use-classroom-live";
import type { Locale } from "@/i18n/copy";

const button =
  "rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-semibold disabled:opacity-45";
const primary =
  "rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-white disabled:opacity-45";
const input =
  "mt-1 block w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2";
const panel = "space-y-3 rounded-xl border border-[var(--border)] p-4";
const muted = "text-sm text-[var(--muted)]";
const endpoint = "/api/classroom/live";
type HistoryEntry = Pick<
  LiveSession,
  "id" | "lessonTitle" | "title" | "status"
>;

function lessonOption(choice: LiveChoice) {
  return JSON.stringify([choice.lessonKey, choice.version]);
}

async function readJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body = await response.json();
  if (!response.ok)
    throw new Error(
      body.reasonCode ??
        body.validation?.reasonCode ??
        "request-" + response.status,
    );
  return body as T;
}

function issueMessage(code: string, zh: boolean) {
  if (code.includes("401") || code.includes("teacher-session")) {
    return zh
      ? "教师登录已过期，请重新登录后返回。"
      : "Your teacher sign-in expired. Sign in again and return.";
  }
  if (
    code.includes("unassigned") ||
    code.includes("ungrouped") ||
    code.includes("group-required")
  ) {
    return zh
      ? "请检查本班的分组和待入组名单。"
      : "Check the groups and unassigned students in this class.";
  }
  if (
    code.includes("active") ||
    code.includes("ended") ||
    code.includes("conflict")
  ) {
    return zh
      ? "课堂状态已改变，请刷新后查看。"
      : "The class state changed. Refresh to see its current state.";
  }
  return zh
    ? "操作未确认。请检查连接，刷新后核对课堂状态。"
    : "The operation is unconfirmed. Check your connection and refresh the class state.";
}

export function ClassroomLiveTeacher({
  courseId,
  classId,
  locale,
  onPrepare,
  onStudents,
  initialSessionId,
}: {
  courseId: string;
  classId: string;
  locale: Locale;
  onPrepare: () => void;
  onStudents: () => void;
  initialSessionId?: string;
}) {
  const zh = locale === "zh-CN";
  const [choices, setChoices] = useState<LiveChoice[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyId, setHistoryId] = useState(initialSessionId ?? "");
  const [selectedLesson, setSelectedLesson] = useState("");
  const [selectedActivity, setSelectedActivity] = useState("");
  const [selectedQuestion, setSelectedQuestion] = useState("");
  const [choicesError, setChoicesError] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [writeError, setWriteError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const retry = useRef<{ command: string; key: string } | null>(null);
  const optionVersion = useRef(0);
  const base =
    endpoint + "?" + new URLSearchParams({ courseId, classId, lang: locale });
  const {
    data: view,
    status,
    refresh,
    updatedAt,
  } = useClassroomLive(
    { courseId, classId, sessionId: historyId || undefined },
    locale,
    true,
    5000,
  );
  const readError = status !== undefined;

  const readOptions = useCallback(async () => {
    const token = ++optionVersion.current;
    const [tasks, sessions] = await Promise.allSettled([
      readJson<{ choices: LiveChoice[] }>(base + "&choices=1"),
      readJson<{ sessions: HistoryEntry[] }>(base + "&history=1"),
    ]);
    if (token !== optionVersion.current) return;
    const availableTasks = tasks.status === "fulfilled" ? tasks.value?.choices : undefined;
    const previousSessions = sessions.status === "fulfilled" ? sessions.value?.sessions : undefined;
    if (Array.isArray(availableTasks)) setChoices(availableTasks);
    if (Array.isArray(previousSessions)) setHistory(previousSessions);
    setChoicesError(!Array.isArray(availableTasks));
    setHistoryError(!Array.isArray(previousSessions));
  }, [base]);

  useEffect(() => {
    const timer = setTimeout(() => void readOptions(), 0);
    return () => clearTimeout(timer);
  }, [readOptions]);

  async function command(action: string, extra: Record<string, string> = {}) {
    if (busy) return;
    setBusy(true);
    setWriteError("");
    const payload = { courseId, classId, lang: locale, action, ...extra };
    const serialized = JSON.stringify(payload);
    if (retry.current?.command !== serialized)
      retry.current = { command: serialized, key: crypto.randomUUID() };
    try {
      await readJson(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": retry.current.key,
        },
        body: serialized,
      });
      retry.current = null;
      setConfirmEnd(false);
    } catch (error) {
      setWriteError(
        issueMessage(error instanceof Error ? error.message : "", zh),
      );
    } finally {
      await Promise.all([refresh(), readOptions()]);
      setBusy(false);
    }
  }

  async function split() {
    if (busy) return;
    setBusy(true);
    setWriteError("");
    try {
      await readJson(
        "/api/teaching/courses/" +
          encodeURIComponent(courseId) +
          "/groups/auto-split",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ classId, groupSize: 3 }),
        },
      );
    } catch (error) {
      setWriteError(
        issueMessage(error instanceof Error ? error.message : "", zh),
      );
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  function selectHistory(id: string) {
    setWriteError("");
    setConfirmEnd(false);
    setHistoryId(id);
  }

  const lessons = [
    ...new Map(
      choices.map((choice) => [lessonOption(choice), choice]),
    ).values(),
  ];
  const lesson =
    lessons.find((choice) => lessonOption(choice) === selectedLesson) ??
    lessons[0];
  const tasks = choices.filter(
    (choice) => lesson && lessonOption(choice) === lessonOption(lesson),
  );
  const choice =
    tasks.find((task) => task.activityId === selectedActivity) ?? tasks[0];
  const questions = choice?.questions ?? [];
  const question =
    questions.find((item) => item.id === selectedQuestion) ??
    questions.find(
      (item) => item.id === "cycle-model" || item.id === "proof-direction",
    ) ??
    questions[0];
  const session = view?.session;
  const active = session?.status === "active";
  const managementDisabled = busy || readError || Boolean(historyId);
  const canStart = Boolean(
    view?.groupsEnabled &&
    view.rosterGroupCount > 0 &&
    choice &&
    !active &&
    !managementDisabled &&
    !choicesError,
  );
  const isReviewing = Boolean(historyId);

  return (
    <section
      aria-label={zh ? "小组协作课堂" : "Group collaboration classroom"}
      className="space-y-4"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold">
            {zh ? "小组协作课堂" : "Group collaboration classroom"}
          </h2>
          {updatedAt && (
            <p className={muted}>
              {zh ? "更新于 " : "Updated "}
              {new Date(updatedAt).toLocaleTimeString(locale)}
            </p>
          )}
        </div>
        <button
          type="button"
          className={button}
          onClick={() => {
            void refresh();
            void readOptions();
          }}
        >
          {zh ? "刷新课堂" : "Refresh class"}
        </button>
      </header>
      {readError && (
        <p role="alert">
          {zh
            ? "课堂状态暂时未能更新，请刷新核对。"
            : "The class state could not be refreshed. Refresh to verify it."}
        </p>
      )}
      {choicesError && (
        <p role="alert">
          {zh
            ? "本班已发布的课时未能读取，请刷新课堂。"
            : "Could not load the lessons published to this class. Refresh to retry."}
        </p>
      )}
      {historyError && (
        <p role="alert">
          {zh
            ? "课堂历史未能读取，请刷新重试。"
            : "Could not load class history. Refresh to retry."}
        </p>
      )}
      {writeError && <p role="alert">{writeError}</p>}
      {!view && !readError && (
        <p role="status">{zh ? "正在读取本班课堂…" : "Loading this class…"}</p>
      )}
      {(history.length > 0 || historyId) && (
        <label className="block max-w-xl text-sm font-semibold">
          {zh ? "课堂记录" : "Class history"}
          <select
            className={input}
            value={historyId}
            onChange={(e) => selectHistory(e.target.value)}
            disabled={busy}
          >
            <option value="">{zh ? "当前课堂" : "Current class"}</option>
            {historyId && !history.some((entry) => entry.id === historyId) && (
              <option value={historyId}>
                {session?.title ??
                  (zh ? "所选课堂记录" : "Selected class record")}
              </option>
            )}
            {history
              .filter((entry) => entry.status === "ended")
              .map((entry, i) => (
                <option key={entry.id} value={entry.id}>
                  {i + 1}. {entry.lessonTitle} · {entry.title}
                </option>
              ))}
          </select>
        </label>
      )}
      {view && !isReviewing && !active && (
        <section className={panel}>
          <h3 className="font-semibold">
            {zh ? "准备上课" : "Prepare to teach"}
          </h3>
          {lesson && choice ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-semibold">
                {zh ? "本班已发布的课时" : "Lessons published to this class"}
                <select
                  className={input}
                  value={lessonOption(lesson)}
                  onChange={(e) => {
                    setSelectedLesson(e.target.value);
                    setSelectedActivity("");
                    setSelectedQuestion("");
                  }}
                >
                  {lessons.map((item) => (
                    <option key={lessonOption(item)} value={lessonOption(item)}>
                      {item.lessonTitle} · V{item.version}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm font-semibold">
                {zh ? "本节任务" : "Class task"}
                <select
                  className={input}
                  value={choice.activityId}
                  onChange={(e) => {
                    setSelectedActivity(e.target.value);
                    setSelectedQuestion("");
                  }}
                >
                  {tasks.map((item) => (
                    <option key={item.activityId} value={item.activityId}>
                      {item.title}
                    </option>
                  ))}
                </select>
              </label>
              {question && (
                <label className="min-w-0 text-sm font-semibold sm:col-span-2">
                  {zh ? "小组讨论题" : "Group discussion question"}
                  <select
                    className={input}
                    value={question.id}
                    onChange={(e) => setSelectedQuestion(e.target.value)}
                  >
                    {questions.map((item, index) => (
                      <option key={item.id} value={item.id}>
                        {index + 1}.{" "}
                        {item.prompt.length > 64
                          ? item.prompt.slice(0, 64) + "…"
                          : item.prompt}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <p className="whitespace-pre-wrap break-words rounded-lg bg-[var(--surface-elevated)] p-3 text-sm sm:col-span-2">
                <strong>
                  {zh ? "各组将看到的题目" : "Prompt shown to every group"}
                </strong>
                {"　"}
                {question?.prompt ?? choice.brief}
              </p>
            </div>
          ) : (
            <p className={muted}>
              {zh
                ? "先向本班发布一个含任务的课时。"
                : "Publish a lesson with a task to this class first."}
            </p>
          )}
          <button type="button" className={button} onClick={onPrepare}>
            {zh ? "准备或发布课时" : "Prepare or publish a lesson"}
          </button>
          {!view.groupsEnabled && (
            <p role="status">
              {zh
                ? "此环境尚未开启小组协作，请联系管理员启用后开课。"
                : "Group collaboration is disabled here. Ask your administrator to enable it before starting."}
            </p>
          )}
          {view.groupsEnabled && !view.rosterGroupCount && (
            <p className={muted}>
              {zh
                ? "还没有本班小组。先批准入班申请并分组。"
                : "This class has no groups yet. Approve the roster and assign groups."}
            </p>
          )}
          {view.groupsEnabled && (
            <p className={muted}>
              {zh ? "本班现有小组" : "Class groups"} · {view.rosterGroupCount}
            </p>
          )}
          <button
            type="button"
            className={primary}
            disabled={!canStart}
            onClick={() =>
              choice &&
              void command("start", {
                lessonKey: choice.lessonKey,
                activityId: choice.activityId,
                ...(question ? { questionId: question.id } : {}),
              })
            }
          >
            {zh ? "开始上课" : "Start class"}
          </button>
        </section>
      )}
      {view && !isReviewing && (
        <div className={panel}>
          <h3 className="font-semibold">{zh ? "本班分组" : "Class groups"}</h3>
          <p>
            {zh ? "未分组" : "Unassigned"} · {view.unassigned.length}
          </p>
          {view.unassigned.length > 0 && (
            <ul className="flex flex-wrap gap-2 text-sm">
              {view.unassigned.map((member) => (
                <li
                  key={member.account}
                  className="rounded-md bg-[var(--surface-elevated)] px-2 py-1"
                >
                  {member.displayName} ({member.account})
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            {view.unassigned.length >= 2 && view.groupsEnabled && (
              <button
                type="button"
                disabled={managementDisabled}
                className={button}
                onClick={() => void split()}
              >
                {zh
                  ? "将本班未分组学生按三人分组"
                  : "Split this class’s unassigned students into groups of three"}
              </button>
            )}
            <button type="button" className={button} onClick={onStudents}>
              {zh
                ? "调整小组或审批名单"
                : "Manage groups or approve the roster"}
            </button>
          </div>
        </div>
      )}
      {view && session && (
        <section className={panel} key={session.id}>
          <header className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className={muted}>
                {active
                  ? zh
                    ? "上课中"
                    : "In session"
                  : zh
                    ? "已结束"
                    : "Finished"}
              </p>
              <h3 className="text-xl font-semibold">{session.lessonTitle}</h3>
              <p>{session.title}</p>
            </div>
            {active && !isReviewing && (
              <button
                type="button"
                disabled={managementDisabled}
                className={button}
                onClick={() => setConfirmEnd(true)}
              >
                {zh ? "结束本节课堂" : "End this class"}
              </button>
            )}
          </header>
          <p className="whitespace-pre-wrap break-words text-sm">
            <strong>{zh ? "本节讨论题" : "Discussion prompt"}</strong>{"　"}{session.brief}
          </p>
          {confirmEnd && active && (
            <div className="space-y-2">
              <p>
                {zh
                  ? "结束后，本节讨论和结论可回看，小组将停止写入。"
                  : "Ending this class closes group writing and keeps the discussion and conclusions for review."}
              </p>
              <button
                type="button"
                className={button}
                onClick={() => setConfirmEnd(false)}
              >
                {zh ? "继续上课" : "Keep teaching"}
              </button>{" "}
              <button
                type="button"
                className={primary}
                disabled={managementDisabled}
                onClick={() => void command("end", { sessionId: session.id })}
              >
                {zh ? "确认结束本节" : "Confirm end of class"}
              </button>
            </div>
          )}
          <GroupOverview
            session={session}
            groups={view.groups}
            locale={locale}
            disabled={managementDisabled}
            onPause={(group) =>
              void command(group.paused ? "resume" : "pause", {
                sessionId: session.id,
                groupId: group.id,
              })
            }
          />
          <Link
            className="inline-block font-semibold text-[var(--accent)] underline"
            href={
              "/teaching/activities/" +
              encodeURIComponent(session.activityId) +
              "/submissions"
            }
          >
            {zh ? "评阅本节个人作业" : "Review individual work for this task"}
          </Link>
        </section>
      )}
    </section>
  );
}

function GroupOverview({
  session,
  groups,
  locale,
  disabled,
  onPause,
}: {
  session: LiveSession;
  groups: LiveGroup[];
  locale: Locale;
  disabled: boolean;
  onPause: (group: LiveGroup) => void;
}) {
  const zh = locale === "zh-CN";
  const active = session.status === "active";
  const completed = groups.filter(
    (group) => group.conclusion.trim() && group.stage === "done",
  );
  const help = groups.filter((group) => group.help);
  const stageLabels = zh
    ? {
        initial: "形成初稿",
        revision: "修订理由",
        conclusion: "整理结论",
        done: "已交结论",
      }
    : {
        initial: "Initial idea",
        revision: "Revise reasoning",
        conclusion: "Prepare conclusion",
        done: "Conclusion submitted",
      };
  const sorted = [...groups].sort((a, b) => Number(b.help) - Number(a.help));
  return (
    <div className="space-y-4">
      <p>
        {zh ? "已交结论" : "Conclusions submitted"} · {completed.length}/
        {groups.length}　{zh ? "正在求助" : "Requesting help"} · {help.length}
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        {sorted.map((group) => (
          <article key={group.id} className={panel}>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <h4 className="font-semibold">
                {group.name} <span className={muted}>({group.members})</span>
              </h4>
              <p className="text-sm">{stageLabels[group.stage]}</p>
            </div>
            {group.help && (
              <p className="font-semibold text-[var(--accent)]">
                {zh ? "正在请求教师帮助" : "Teacher help requested"}
              </p>
            )}
            {group.paused && (
              <p>
                {zh
                  ? "AI 主持已暂停，师生仍可讨论。"
                  : "AI facilitation is paused. Students and teachers can still discuss."}
              </p>
            )}
            {group.hostStatus === "failed" && (
              <p>
                {zh
                  ? "数学助教未能回应，教师可进组指导。"
                  : "The math facilitator could not respond. Open the group to guide it."}
              </p>
            )}
            {group.initial && (
              <p className="whitespace-pre-wrap break-words text-sm">
                <strong>{zh ? "初步解释" : "Initial idea"}</strong>　
                {group.initial}
              </p>
            )}
            {group.revision && (
              <p className="whitespace-pre-wrap break-words text-sm">
                <strong>{zh ? "修订理由" : "Revision"}</strong>　
                {group.revision}
              </p>
            )}
            {group.conclusion && (
              <p className="whitespace-pre-wrap break-words text-sm">
                <strong>{zh ? "本组结论" : "Conclusion"}</strong>　
                {group.conclusion}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Link
                className={button}
                href={liveClassHref({
                  courseId: session.courseId,
                  classId: session.classId,
                  sessionId: session.id,
                  groupId: group.id,
                })}
              >
                {active
                  ? zh
                    ? "进组指导"
                    : "Guide group"
                  : zh
                    ? "回看讨论"
                    : "Review discussion"}
              </Link>
              {active && (
                <button
                  type="button"
                  disabled={disabled}
                  className={button}
                  onClick={() => onPause(group)}
                >
                  {group.paused
                    ? zh
                      ? "恢复 AI 主持"
                      : "Resume AI facilitation"
                    : zh
                      ? "暂停 AI 主持"
                      : "Pause AI facilitation"}
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
      {completed.length >= 2 && (
        <ConclusionComparison groups={completed} zh={zh} />
      )}
    </div>
  );
}

function ConclusionComparison({
  groups,
  zh,
}: {
  groups: LiveGroup[];
  zh: boolean;
}) {
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const a = groups.find((group) => group.id === first) ?? groups[0];
  const alternatives = groups.filter((group) => group.id !== a.id);
  const b =
    alternatives.find((group) => group.id === second) ?? alternatives[0];
  return (
    <section className={panel}>
      <h4 className="font-semibold">{zh ? "课堂讲评" : "Class debrief"}</h4>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>
          {zh ? "第一份结论" : "First conclusion"}
          <select
            className={input}
            value={a.id}
            onChange={(e) => setFirst(e.target.value)}
          >
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {zh ? "第二份结论" : "Second conclusion"}
          <select
            className={input}
            value={b.id}
            onChange={(e) => setSecond(e.target.value)}
          >
            {alternatives.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <button
        type="button"
        className={button}
        onClick={() => dialog.current?.showModal()}
      >
        {zh ? "投影两份结论" : "Project two conclusions"}
      </button>
      <dialog
        ref={dialog}
        aria-label={zh ? "两组结论" : "Two group conclusions"}
        className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-y-auto bg-[var(--surface)] p-6 text-[var(--foreground)] backdrop:bg-black"
      >
        <div className="mx-auto max-w-6xl space-y-6">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-3xl font-semibold">
              {zh ? "比较两组结论" : "Compare two group conclusions"}
            </h2>
            <button
              type="button"
              className={button}
              onClick={() => dialog.current?.close()}
            >
              {zh ? "退出投影" : "Close projection"}
            </button>
          </div>
          <div className="grid gap-5 md:grid-cols-2">
            {[a, b].map((group, index) => (
              <article key={group.id} className={panel}>
                <h3 className="text-xl font-semibold">
                  {zh ? "结论" : "Conclusion"} {index === 0 ? "A" : "B"}
                </h3>
                <p className="whitespace-pre-wrap break-words text-2xl leading-relaxed">
                  {group.conclusion}
                </p>
              </article>
            ))}
          </div>
        </div>
      </dialog>
    </section>
  );
}
