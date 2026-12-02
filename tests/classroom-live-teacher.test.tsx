import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { ClassroomLiveTeacher } from "@/components/pages/classroom-live-teacher";
import {
  initialLiveGroup,
  type LiveSession,
  type LiveView,
} from "@/lib/classroom-live/domain";

const tasks = ["计数", "归纳法"].map((title, i) => ({
  lessonKey: "lesson-" + i,
  lessonTitle: title,
  version: i + 1,
  activityId: "task-" + i,
  title: title + "作业",
  brief: "说明理由",
  questions:
    i === 1
      ? [
          { id: "odd-sum-proof", prompt: "说明图中每次增加几个点。" },
          { id: "proof-direction", prompt: "在证明中找出倒向蕴含。" },
        ]
      : [],
}));
const session: LiveSession = {
  ...tasks[1],
  id: "session-b",
  courseId: "math",
  classId: "class-a",
  status: "active",
};
const groups = [
  { ...initialLiveGroup({ id: "g1", name: "甲组", members: 3 }), help: true },
  { ...initialLiveGroup({ id: "g2", name: "乙组", members: 2 }) },
];
function teacherView(overrides: Partial<LiveView> = {}): LiveView {
  return {
    role: "teacher",
    session: null,
    groups,
    group: null,
    groupsEnabled: true,
    rosterGroupCount: 2,
    unassigned: [],
    ...overrides,
  };
}
function mount(view: LiveView, onPost = vi.fn(), history: LiveSession[] = []) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const address = new URL(url, "http://localhost");
    if (init?.method === "POST") {
      onPost(address.pathname, JSON.parse(String(init.body)), init.headers);
      return Response.json({ ok: true });
    }
    if (address.searchParams.has("choices"))
      return Response.json({ choices: tasks });
    if (address.searchParams.has("history"))
      return Response.json({ sessions: history });
    return Response.json(view);
  });
  vi.stubGlobal("fetch", fetcher);
  render(
    <ClassroomLiveTeacher
      courseId="math"
      classId="class-a"
      locale="zh-CN"
      onPrepare={vi.fn()}
      onStudents={vi.fn()}
    />,
  );
  return fetcher;
}
beforeEach(() => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("live classroom teacher workspace", () => {
  it("starts the selected second lesson for this class and sends a retry key", async () => {
    const post = vi.fn();
    mount(teacherView(), post);
    const lessons = await screen.findByRole("combobox", {
      name: "本班已发布的课时",
    });
    fireEvent.change(lessons, {
      target: { value: JSON.stringify(["lesson-1", 2]) },
    });
    expect(screen.getByRole("combobox", { name: "本节任务" })).toHaveProperty(
      "value",
      "task-1",
    );
    const question = screen.getByRole("combobox", { name: "小组讨论题" });
    expect(question).toHaveProperty("value", "proof-direction");
    fireEvent.change(question, { target: { value: "odd-sum-proof" } });
    expect(
      screen.getByText("各组将看到的题目").parentElement?.textContent,
    ).toContain("说明图中每次增加几个点。");
    fireEvent.click(screen.getByRole("button", { name: "开始上课" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/classroom/live",
        expect.objectContaining({
          action: "start",
          courseId: "math",
          classId: "class-a",
          lessonKey: "lesson-1",
          activityId: "task-1",
          questionId: "odd-sum-proof",
        }),
        expect.objectContaining({ "idempotency-key": expect.any(String) }),
      ),
    );
  });
  it("splits only the active class and can start after historic rooms were replaced", async () => {
    const post = vi.fn();
    const finished = { ...session, status: "ended" as const };
    mount(
      teacherView({
        session: finished,
        groups: [],
        rosterGroupCount: 3,
        unassigned: [
          { account: "a", displayName: "阿明" },
          { account: "b", displayName: "小红" },
        ],
      }),
      post,
      [finished],
    );
    await screen.findByRole("combobox", { name: "本节任务" });
    expect(screen.getByRole("button", { name: "开始上课" })).toHaveProperty(
      "disabled",
      false,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "将本班未分组学生按三人分组" }),
    );
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/teaching/courses/math/groups/auto-split",
        { classId: "class-a", groupSize: 3 },
        expect.anything(),
      ),
    );
  });
  it("routes teacher help to the exact group and pauses only its AI facilitator", async () => {
    const post = vi.fn();
    mount(teacherView({ session }), post);
    const target = (await screen.findByText("正在请求教师帮助")).closest(
      "article",
    )!;
    const href = within(target)
      .getByRole("link", { name: "进组指导" })
      .getAttribute("href")!;
    expect(
      Object.fromEntries(new URL(href, "http://localhost").searchParams),
    ).toEqual({
      courseId: "math",
      classId: "class-a",
      sessionId: "session-b",
      groupId: "g1",
    });
    fireEvent.click(
      within(target).getByRole("button", { name: "暂停 AI 主持" }),
    );
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/classroom/live",
        expect.objectContaining({
          action: "pause",
          courseId: "math",
          classId: "class-a",
          sessionId: "session-b",
          groupId: "g1",
        }),
        expect.anything(),
      ),
    );
  });
  it("projects only the two selected conclusions without roster identities or messages", async () => {
    mount(
      teacherView({
        session,
        groups: groups.map((g, i) => ({
          ...g,
          stage: "done",
          initial: "不公开的初稿",
          conclusion: "归纳结论" + i,
        })),
      }),
    );
    const open = await screen.findByRole("button", { name: "投影两份结论" });
    const modal = screen.getByRole("dialog", {
      hidden: true,
    }) as HTMLDialogElement;
    const showModal = vi.fn(() => {
      modal.open = true;
    });
    Object.defineProperty(modal, "showModal", { value: showModal });
    fireEvent.click(open);
    expect(showModal).toHaveBeenCalled();
    const projection = screen.getByRole("dialog", { name: "两组结论" });
    expect(within(projection).getByText("归纳结论0")).toBeTruthy();
    expect(within(projection).getByText("归纳结论1")).toBeTruthy();
    expect(within(projection).queryByText("甲组")).toBeNull();
    expect(within(projection).queryByText("不公开的初稿")).toBeNull();
  });
});
