import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ClassroomLivePage } from "@/components/pages/classroom-live-page";
import { ClassroomLiveEntry } from "@/components/pages/classroom-live-entry";
import { CoursePlazaPage } from "@/components/pages/course-plaza-page";
import {
  initialLiveGroup,
  type LiveRoom,
  type LiveSession,
  type LiveView,
} from "@/lib/classroom-live/domain";
import { SessionUserProvider } from "@/components/providers/session-user";

vi.mock("@/components/providers/app-preferences", () => ({
  useAppPreferences: () => ({ locale: "zh-CN" }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
const scope = {
  courseId: "math",
  classId: "class-1",
  sessionId: "session-2",
  groupId: "group-a",
};
const session: LiveSession = {
  ...scope,
  id: "session-2",
  lessonKey: "lesson-2",
  lessonTitle: "归纳法",
  activityId: "proof",
  version: 2,
  title: "审查证明",
  brief: "定位推理中的问题",
  status: "active",
};
const group: LiveRoom = {
  ...initialLiveGroup({ id: "group-a", name: "甲组", members: 3 }),
  messages: [],
};
function view(partial: Partial<LiveView> = {}): LiveView {
  return {
    session,
    groups: [group],
    unassigned: [],
    group,
    groupsEnabled: true,
    rosterGroupCount: 1,
    role: "student",
    ...partial,
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});
it("opens the teacher-selected second activity rather than the first catalog lesson", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(view())),
  );
  render(
    <SessionUserProvider
      initialSessionUser={{
        role: "student",
        account: "s",
        displayName: "S",
        department: "",
      }}
    >
      <ClassroomLiveEntry courseId="math" classId="class-1" />
    </SessionUserProvider>,
  );
  const href = (
    await screen.findByRole("link", { name: "进入当前课堂" })
  ).getAttribute("href");
  expect(href).toBe(
    "/learning/classroom?courseId=math&classId=class-1&sessionId=session-2&groupId=group-a",
  );
});
it("hosts once for a pending stage and keeps the exact individual task and ordinary discussion available after AI fails", async () => {
  const actions: Record<string, unknown>[] = [];
  let hostFailed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        actions.push(body);
        expect(
          (init.headers as Record<string, string>)["idempotency-key"],
        ).toBeTruthy();
        if (body.action === "host") hostFailed = true;
        return Response.json({ ok: true });
      }
      return Response.json(
        view({
          group: { ...group, hostStatus: hostFailed ? "failed" : "pending" },
        }),
      );
    }),
  );
  render(<ClassroomLivePage scope={scope} />);
  expect(
    await screen.findByText("AI 主持暂时不可用，可继续讨论与提交。"),
  ).toBeTruthy();
  expect(actions.filter((a) => a.action === "host")).toHaveLength(1);
  const back = screen.getByRole("link", { name: "返回个人任务" });
  expect(back.getAttribute("href")).toBe(
    "/learning?courseId=math&classId=class-1&lessonKey=lesson-2&activityId=proof",
  );
  fireEvent.change(screen.getByLabelText("小组发言"), {
    target: { value: "归纳假设在哪里使用？" },
  });
  fireEvent.click(screen.getByRole("button", { name: "发送发言" }));
  await waitFor(() =>
    expect(actions).toContainEqual(
      expect.objectContaining({
        action: "message",
        text: "归纳假设在哪里使用？",
        groupId: "group-a",
      }),
    ),
  );
  fireEvent.change(screen.getByLabelText("本组初步判断"), {
    target: { value: "前提与结论颠倒。" },
  });
  fireEvent.click(screen.getByRole("button", { name: "提交初步判断" }));
  await waitFor(() =>
    expect(actions).toContainEqual(
      expect.objectContaining({
        action: "advance",
        stage: "initial",
        text: "前提与结论颠倒。",
      }),
    ),
  );
});
it.each([
  ["unassigned", true],
  ["disabled", false],
] as const)(
  "shows a corrective state when %s and never posts to a private room",
  async (_, groupsEnabled) => {
    const fetcher = vi.fn(async () =>
      Response.json(view({ groupsEnabled, groups: [], group: null })),
    );
    vi.stubGlobal("fetch", fetcher);
    render(<ClassroomLivePage scope={{ ...scope, groupId: undefined }} />);
    expect(
      await screen.findByText(groupsEnabled ? /尚未分组/ : /小组房间尚未开启/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "发送发言" })).toBeNull();
    expect(
      fetcher.mock.calls
        .flat()
        .some((v) => (v as RequestInit)?.method === "POST"),
    ).toBe(false);
  },
);
it("keeps ended sessions readable and sends no requests to the host", async () => {
  const calls = vi.fn(async () =>
    Response.json(
      view({
        session: { ...session, status: "ended" },
        group: {
          ...group,
          stage: "done",
          conclusion: "方向需要重写",
          messages: [
            {
              id: "m",
              role: "teacher",
              author: "王老师",
              text: "检查起点",
              createdAt: "2026-01-01",
            },
          ],
        },
      }),
    ),
  );
  vi.stubGlobal("fetch", calls);
  render(<ClassroomLivePage scope={scope} />);
  expect(await screen.findByText("方向需要重写")).toBeTruthy();
  expect(screen.getByText("检查起点")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(
    calls.mock.calls.flat().some((v) => (v as RequestInit)?.method === "POST"),
  ).toBe(false);
});
it("updates a pending admission in the same page after the teacher approves", async () => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/courses");
  const memberships = [
    {
      membershipId: "m1",
      classId: "class-1",
      membershipStatus: "pending-teacher-review",
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.includes("invite-codes")
          ? { membership: memberships[0] }
          : {
              courses: [{ courseId: "math", courseName: "数学" }],
              classes: [
                { courseId: "math", classId: "class-1", className: "一班" },
              ],
              memberships,
            },
      ),
    ),
  );
  render(<CoursePlazaPage inviteParam="12345" />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "申请加入班级" }));
  });
  expect(screen.getByText("加入申请已提交，等待教师审批。")).toBeTruthy();
  memberships[0].membershipStatus = "approved";
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5100);
  });
  expect(screen.getByText("你已加入班级，可以进入课堂。")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "进入获批班级" }).getAttribute("href"),
  ).toContain("classId=class-1");
});

it("keeps the alternate classroom translation collapsed on entry", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        view({
          session: { ...session, status: "ended" },
          reading: {
            title: "本课任务",
            lessonTitle: "数学归纳法",
            brief: "检查论证方向。",
            translation: ["Induction", "Check its direction."],
          },
        }),
      ),
    ),
  );
  render(<ClassroomLivePage scope={scope} />);
  expect(await screen.findByText("检查论证方向。")).toBeTruthy();
  const disclosure = screen.getByText("查看英文译文").closest("details");
  expect(disclosure?.open).toBe(false);
  expect(disclosure?.textContent).toContain("Check its direction.");
});
