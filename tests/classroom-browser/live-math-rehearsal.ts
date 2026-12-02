import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { join } from "node:path";
import type { LiveView } from "../../src/lib/classroom-live/domain";
import { api, authenticatedFetch, checked, key, evidenceDir, type Lesson, type InitialCredential } from "./pilot-helpers";

type Rehearsal = {
  teacher: Page;
  classroomPages: Map<string, Page>;
  students: { credential: InitialCredential; request: APIRequestContext }[];
  groups: { groupId: string; members: { studentId: string }[] }[];
  courseId: string;
  classId: string;
  lessons: Lesson[];
};
export async function rehearseLiveMathClass({teacher, classroomPages, students, groups, courseId, classId, lessons}: Rehearsal) {
  const pages = students.slice(0,6).map(s => classroomPages.get(s.credential.account)!);
  const localRoute = "/api/classroom/live";
  const receipts: { lesson: number; conclusions: number }[] = [];
  // Start with lesson TWO. A site that just routes to its first item fails here.
  for (const position of [2,1]) {
    const lesson = lessons.find(item => item.position === position)!;
    const list = teacher.getByRole("combobox", { name: /本班已发布的课时/ });
    const label = await list.getByRole("option").filter({ hasText: lesson.title }).innerText();
    await list.selectOption({label});
    const questionId = position === 2 ? "proof-direction" : "cycle-model";
    await teacher.getByRole("combobox",{name:"小组讨论题",exact:true}).selectOption(questionId);
    const started = teacher.waitForResponse(r => new URL(r.url()).pathname === localRoute && r.request().method() === "POST" && r.request().postDataJSON().action === "start");
    await teacher.getByRole("button", {name:"开始上课",exact:true}).click();
    const startResponse = await started;
    expect(startResponse.request().postDataJSON().questionId).toBe(questionId);
    const {id:sessionId} = await checked<{id:string}>(startResponse, "start-live-class");
    const base = {courseId,classId,sessionId};
    const get = (request:APIRequestContext, groupId?:string) =>
      api<LiveView>(request,"GET",localRoute+"?"+new URLSearchParams({...base,...(groupId?{groupId}:{})}));
    const act = (request:APIRequestContext, groupId:string, action:string, rest:Record<string,string> = {}) =>
      api(request,"POST",localRoute,{...base,groupId,action,...rest},undefined,action,key());
    const outlines = ["我们先判断证明的方向。","原论证从结论出发，需要检验反向。"];
    if (position === 2) {
      await Promise.all(pages.map(async page => {
        await page.getByRole("link",{name:"进入当前课堂",exact:true}).first().click({timeout:40_000});
        await expect(page.getByRole("region",{name:"本组讨论"})).toBeVisible();
        await expect(page.getByRole("list",{name:"讨论记录"}).getByText("数学助教 · AI",{exact:true})).toBeVisible();
      }));
      await Promise.all([0,1].map(async g => {
        const page = pages[3*g];
        await page.getByLabel("本组初步判断",{exact:true}).fill(outlines[g]);
        await page.getByRole("button",{name:"提交初步判断",exact:true}).click();
        await expect(pages[3*g+1].getByRole("list",{name:"讨论记录"}).getByRole("listitem")
          .filter({hasText:"数学助教 · AI"}).filter({hasText:outlines[g].slice(0,7)})).toBeVisible();
      }));
      await pages[3].getByRole("button",{name:"向教师求助",exact:true}).click();
      const card = teacher.locator("article").filter({hasText:"正在请求教师帮助"});
      await expect(card).toHaveCount(1);
      await teacher.screenshot({path:join(evidenceDir, "live-teacher-oversight.png")});
      await pages[1].screenshot({path:join(evidenceDir, "live-student-phone.png"), fullPage:true});
      await card.getByRole("button",{name:"暂停 AI 主持"}).click();
      await expect(pages[3].getByText("教师已暂停 AI 主持，可继续组内讨论。",{exact:true})).toBeVisible();
      const guidance = await teacher.context().newPage();
      await guidance.goto(await card.getByRole("link",{name:"进组指导"}).getAttribute("href") as string);
      await guidance.getByLabel("小组发言",{exact:true}).fill("请把蕴含的方向画出来。");
      await guidance.getByRole("button",{name:"发送发言",exact:true}).click();
      await expect(pages[4].getByText("请把蕴含的方向画出来。",{exact:true})).toBeVisible();
      await guidance.close();
      await teacher.getByRole("button",{name:"恢复 AI 主持"}).click();
    }
    await Promise.all(groups.map(async (group, i) => {
      const [a,b] = group.members.map(member => students.find(s => s.credential.account === member.studentId)!.request);
      const gid = group.groupId;
      if (position === 1 || i >= 2) {
        // Several devices open the same group at once. Its first AI message must be unique.
        await Promise.all([act(a,gid,"host",{stage:"initial"}),act(b,gid,"host",{stage:"initial"})]);
        await act(a,gid,"advance",{stage:"initial",text:i===9 && position===2?"模拟主持服务不可用":"本组判断 "+i});
      }
      await act(a,gid,"host",{stage:"revision"});
      const expectedHost = i===9 && position===2 ? "failed" : "ready";
      await expect.poll(async () => (await get(b,gid)).group?.hostStatus).toBe(expectedHost);
      if (i===9 && position===2) {
        expect((await get(b,gid)).group?.hostStatus).toBe("failed");
        await act(b,gid,"message",{text:"我们继续比较证明的方向。"});
      }
      if (position===2 && i<2) {
        const page = pages[3*i+1];
        await page.getByLabel("本组修订",{exact:true}).fill("修订后的理由 "+i);
        await page.getByRole("button",{name:"提交修订",exact:true}).click();
        await expect(page.getByLabel("本组结论",{exact:true})).toBeVisible();
      } else await act(b,gid,"advance",{stage:"revision",text:"修订后的理由 "+i});
      await act(a,gid,"host",{stage:"conclusion"});
      await expect.poll(async () => (await get(b,gid)).group?.hostStatus).toBe(expectedHost);
      const conclusion = "第"+position+"课小组论证 "+i;
      if (position===2 && i<2) {
        const page = pages[3*i+2];
        await page.getByLabel("本组结论",{exact:true}).fill(conclusion);
        await page.getByRole("button",{name:"提交小组结论",exact:true}).click();
        await expect.poll(async () => (await get(b,gid)).group?.conclusion).toBe(conclusion);
      } else await act(a,gid,"advance",{stage:"conclusion",text:conclusion});
      const shared = (await get(b,gid)).group!;
      expect(shared.stage).toBe("done");
      expect(shared.conclusion).toBe(conclusion);
      const guided = shared.messages.filter(m=>m.role==="assistant");
      expect(guided).toHaveLength(i===9 && position===2 ? 1 : 3);
      expect(guided.every(m=>!m.text.includes("演练主持：") && !m.text.includes("untrusted-student-message"))).toBe(true);
      expect(shared.messages.some(m=>m.text.includes("PRIVATE-TEACHER-ONLY"))).toBe(false);
    }));
    const refused = await authenticatedFetch(students[0].request,localRoute+"?"+new URLSearchParams({...base,groupId:groups[1].groupId}));
    expect(refused.status()).toBe(403);
    await expect(teacher.getByText(/已交结论 · 10\/10/)).toBeVisible();
    await teacher.getByRole("button",{name:"投影两份结论",exact:true}).click();
    const projection = teacher.getByRole("dialog",{name:"两组结论"});
    await expect(projection).toBeVisible();
    await expect(projection.getByText(new RegExp("第"+position+"课小组论证"))).toHaveCount(2);
    if (position===2) await teacher.screenshot({path:join(evidenceDir,"live-class-debrief.png")});
    await teacher.keyboard.press("Escape");
    if (position===2) {
      await pages[0].getByRole("link",{name:"返回个人任务",exact:true}).click();
      await expect(pages[0].getByRole("heading",{name:lesson.title,exact:true})).toBeVisible();
      await pages[0].getByRole("radio").first().check();
      await pages[0].getByRole("button",{name:"提交检查",exact:true}).click();
      const note = "个人草稿：我需要检查归纳假设的方向。";
      const editor = pages[0].getByLabel("学习产物正文",{exact:true});
      await editor.fill(note);
      await expect(pages[0].getByText("已由服务端保存",{exact:true})).toBeVisible();
      await pages[0].getByRole("link",{name:"进入当前课堂",exact:true}).click();
      await expect(pages[0].getByRole("region",{name:"本组讨论"})).toBeVisible();
      await pages[0].getByRole("link",{name:"返回个人任务",exact:true}).click();
      await expect(editor).toHaveValue(note);
    }
    await teacher.getByRole("button",{name:"结束本节课堂"}).click();
    await teacher.getByRole("button",{name:"确认结束本节"}).click();
    await expect.poll(async () => (await get(students[0].request)).session?.status).toBe("ended");
    expect((await get(students[0].request,groups[0].groupId)).group?.stage).toBe("done");
    receipts.push({lesson:position, conclusions:10});
  }
  return { receipts, browserStudents:6, phoneWidthBrowsers:2, personalDraftReadback:true, testedProvider:"loopback deterministic fixture", approvedRemoteProviderUsed:false };
}
