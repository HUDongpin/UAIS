"use strict";
const { chromium, expect: baseExpect } = require("@playwright/test");
const { createHash, createHmac } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const expect = baseExpect.configure({timeout: 45000});
const origin = "https://www.uais.top", run = "e2e46881883771";
const release = "e2d5e3b8257fc0353f6b167245aff706c647cb68";
const teacher = process.env.UAIS_PILOT_TEACHER_ACCOUNT || process.env.UAIS_SMOKE_ACCOUNT, key = process.env.UAIS_PILOT_TEACHER_PASSWORD || process.env.UAIS_SMOKE_PASSWORD;
const actor = "pilot2-" + run + "-1";
const out = path.resolve(process.env.UAIS_CAPTURE_DIR || process.env.UAIS_REVIEW_CAPTURE_DIR || "/tmp/uais-kang-review-shots");
const studentAliases = ["验收学生甲","验收学生乙"];
const shots = [];
let phase = "initialization", browser;
const same = (a,b) => typeof a === "string" && typeof b === "string" && a.trim().toLowerCase()===b.trim().toLowerCase();
const ok = (value) => { if(!value) throw new Error("scope condition"); };
const url = (pathname, params = {}) => new URL(pathname+"?"+new URLSearchParams(params),origin).href;
async function read(p, pathname, params) {
  const r = await p.request.get(url(pathname,params),{maxRedirects:0,timeout:30000});
  ok(r.status()===200); return r.json();
}
async function context(width,height) {
  const c = await browser.newContext({baseURL:origin,locale:"zh-CN",viewport:{width,height},
    deviceScaleFactor:1.5, serviceWorkers:"block",acceptDownloads:false, colorScheme:"light"});
  await c.addCookies([{url:origin,name:"uais-locale",value:"zh-CN"}]);
  await c.route("**/*", async r => {
    const req=r.request(), u=new URL(req.url());
    if (u.origin!==origin) return r.abort();
    if (!["GET","HEAD","OPTIONS"].includes(req.method()) &&
        !(req.method()==="POST" && u.pathname==="/api/auth/app-session")) return r.abort();
    return r.continue();
  });
  return c;
}
async function login(c, account, password, target) {
  const p=await c.newPage();
  await p.goto(url("/login",{from:target}),{waitUntil:"domcontentloaded"});
  const button=p.getByRole("button",{name:"立即登录",exact:true});
  await expect(button).toBeEnabled();
  await p.getByLabel("账号或邮箱",{exact:true}).fill(account);
  await p.getByLabel("密码",{exact:true}).fill(password);
  const response=p.waitForResponse(r=>r.url()===origin+"/api/auth/app-session" && r.request().method()==="POST",{timeout:40000});
  await button.click(); ok((await response).status()===200);
  await p.waitForURL(u=>u.origin===origin && u.pathname===new URL(target,origin).pathname,{timeout:45000});
  return p;
}
async function capture(p, locator, name, purpose, extra={}) {
  await expect(locator).toBeVisible(); await locator.scrollIntoViewIfNeeded();
  await p.evaluate(()=>document.fonts.ready);
  const png=await locator.screenshot({animations:"disabled",caret:"hide",timeout:30000,...extra});
  await fs.writeFile(path.join(out,name),png,{flag:"wx",mode:0o600});
  shots.push({file:name,scope:purpose,route:new URL(p.url()).pathname,date:new Date().toISOString(),
    width:png.readUInt32BE(16),height:png.readUInt32BE(20),sha256:createHash("sha256").update(png).digest("hex")});
  console.log("captured",name);
}
async function optional(run) { try { await run(); } catch { console.log("optional-shot-omitted"); } }
async function main() {
  process.umask(0o077);
  ok(teacher && key); await fs.mkdir(out,{mode:0o700,recursive:true});
  const packageData = JSON.parse(await fs.readFile(path.resolve("data/classroom-lessons/02-induction.json"),"utf8"));
  const question=packageData.studentContent.questions.find(q=>q.id==="proof-direction");
  const lessonTitle=packageData.studentContent.title;
  browser=await chromium.launch();
  const tc=await context(1000,1000);
  phase="release"; const probe=await tc.newPage(); const h=await read(probe,"/healthz");
  ok(h.gitCommitSha===release.slice(0,7) && h.status==="ok" && h.checks.database==="ok" && h.checks.migrations==="ok"); await probe.close();
  phase="teacher authentication";const t=await login(tc,teacher,key,"/teaching");
  phase="class ownership";const db=await read(t,"/api/teaching/courses");
  ok(db.receipt?.action==="list-courses" && db.receipt.actorId);
  const courses=db.courses.filter(v=>v.courseName==="UAIS 合成课堂验收 "+run && same(v.ownerTeacherId,db.receipt.actorId));
  ok(courses.length===1);const courseId=courses[0].courseId;
  const classes=db.classes.filter(v=>v.courseId===courseId && v.className==="验收测试班 "+run && same(v.ownerTeacherId,db.receipt.actorId));
  ok(classes.length===1); const classId=classes[0].classId, base={courseId,classId};
  const approved=db.memberships.filter(m=>m.courseId===courseId && m.classId===classId && m.membershipStatus==="approved");
  ok(approved.length===2 && [1,2].every(i=>approved.some(m=>m.studentId==="pilot2-"+run+"-"+i)));
  const sessions=(await read(t,"/api/classroom/live",{...base,history:"1"})).sessions;
  ok(sessions.length===1 && sessions[0].status==="ended");
  const sessionId=sessions[0].id; const tv=await read(t,"/api/classroom/live",{...base,sessionId});
  const session=tv.session; ok(tv.role==="teacher" && session?.status==="ended" && session.id===sessionId &&
    session.brief===question.prompt && session.lessonTitle===lessonTitle && session.version===1 &&
    session.questionId===question.id && tv.groups.length===1 && tv.groups[0].members===2);
  const g=tv.groups[0], scope={...base,sessionId,groupId:g.id};
  ok(g.stage==="done" && g.initial && g.revision && g.conclusion);
  phase="teacher review";
  await t.goto(url("/teaching",{...base,sessionId}),{waitUntil:"domcontentloaded"});
  const teacherPanel=t.getByRole("region",{name:"小组协作课堂",exact:true});
  const article=teacherPanel.locator("article").filter({has:t.getByRole("heading",{name:new RegExp(g.name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"))})}).filter({hasText:g.conclusion});
  await expect(article).toHaveCount(1);
  const teacherSession=teacherPanel.locator("section").filter({has:t.getByRole("heading",{name:lessonTitle,exact:true})}).filter({hasText:g.conclusion}).last();
  await optional(()=>capture(t,teacherSession,"teacher-archive.png","教师已结束场次中的公开题面、组进度与论证"));
  await capture(t,article,"teacher-group.png","教师看到的小组发言成果摘要");
  phase="student authentication";
  const sk=createHmac("sha256",key).update(JSON.stringify(["uais-production-pilot-hmac-v1",origin,run,courseId,classId,actor])).digest("base64url");
  const sc=await context(768,1050), roomPath="/learning/classroom?"+new URLSearchParams(scope);
  const p=await login(sc,actor,sk,roomPath);
  phase="student archive";const sv=await read(p,"/api/classroom/live",scope);
  ok(sv.role==="student" && sv.session.id===sessionId && sv.session.status==="ended" && sv.group.id===g.id && sv.group.conclusion===g.conclusion);
  const m=sv.group.messages;
  ok(m.filter(v=>v.role==="assistant").length===3 && m.some(v=>v.role==="teacher") &&
    m.filter(v=>v.role==="student").every(v=>studentAliases.includes(v.author)));
  const room=p.getByRole("region",{name:"本组讨论",exact:true});
  await expect(room).toBeVisible();const list=room.getByRole("list",{name:"讨论记录",exact:true});
  const teacherLabels=list.locator("li > p:first-child").filter({hasText:/^教师 · /});
  await expect(teacherLabels).toHaveCount(1);
  const box=p.locator("main > header").filter({hasText:session.title});
  await optional(()=>capture(p,box,"student-question.png","学生端保存的讨论题与已结束状态"));
  await list.evaluate(n=>{n.scrollTop=0;});
  await capture(p,room,"student-discussion.png","共享发言与数学助教提问，讨论记录滚动至开头",{mask:[teacherLabels],maskColor:"#d0d5db"});
  const teacherMessage=list.getByText(m.find(v=>v.role==="teacher").text,{exact:true});
  await optional(async()=>{await teacherMessage.scrollIntoViewIfNeeded();
    await capture(p,room,"student-discussion-teacher.png","组内教师介入及相邻消息，教师账号显示处遮盖",{mask:[teacherLabels],maskColor:"#d0d5db"});});
  await optional(()=>capture(p,p.getByRole("region",{name:"小组成果",exact:true}),"student-conclusion.png","组内初始判断、修订与结论"));
  phase="personal feedback";const personal={...base,activityId:session.activityId,lessonKey:session.lessonKey};
  await p.goto(url("/learning",personal),{waitUntil:"domcontentloaded"});
  const unit=await read(p,"/api/learning/courses/"+encodeURIComponent(courseId)+"/units/"+encodeURIComponent(session.lessonKey),{activityId:session.activityId});
  const submission=unit.submission,current=submission?.currentVersion;
  ok(unit.unit.courseId===courseId && unit.unit.classId===classId && unit.activity.id===session.activityId && submission.state==="accepted" &&
    unit.feedback.filter(f=>f.status==="released" && f.origin==="teacher" && f.submissionVersionId===current.id).length===1);
  const answer=p.getByLabel("学习产物正文",{exact:true});
  await expect(answer).toHaveValue(current.contentText);
  const answerBox=answer.locator("xpath=ancestor::section[1]");
  await optional(()=>capture(p,answerBox,"student-answer.png","学生的个人答案与任务量规"));
  const feedback=p.getByRole("heading",{name:"教师已发布反馈",exact:true}).locator("xpath=ancestor::section[1]");
  await expect(feedback).toContainText(unit.feedback.find(f=>f.status==="released").feedbackText);
  await capture(p,feedback,"student-feedback.png","学生端教师已发布的个人反馈");
  await fs.writeFile(path.join(out,"source.json"),JSON.stringify({origin,release,run,createdAt:new Date().toISOString(),
    type:"read-only-production-archive",scopes:["approved synthetic class"],shots},null,2),{mode:0o600,flag:"wx"});
}
main().then(()=>console.log("completed",shots.length)).catch(()=>{console.error("capture-failed",phase);process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();});
