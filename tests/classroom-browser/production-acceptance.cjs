"use strict";
// Manual, owner-authorized production acceptance. Use only through an explicitly dispatched manual run.
// All application mutations below come from a visible UI control clicked in a
// freshly authenticated TLS browser. Only synthetic participants are used.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const {chromium, expect: baseExpect} = require("@playwright/test");
const expect=baseExpect.configure({timeout:45000});
const origin = "https://www.uais.top";
const teacherAccount = process.env.UAIS_PILOT_TEACHER_ACCOUNT || process.env.UAIS_SMOKE_ACCOUNT;
const teacherPassword = process.env.UAIS_PILOT_TEACHER_PASSWORD || process.env.UAIS_SMOKE_PASSWORD;
const expected = process.env.UAIS_PILOT_EXPECTED_SHA;
const restoreRun = process.env.UAIS_PILOT_RESUME_RUN_ID || "";
const finishInterrupted = process.argv.includes("--finish-interrupted");
const closeRun = process.env.UAIS_PILOT_CLOSE_RUN_ID || "";
const run = finishInterrupted ? closeRun : restoreRun || process.env.UAIS_PILOT_RUN_ID || crypto.randomBytes(6).toString("hex");
const dir = path.join(os.tmpdir(),(finishInterrupted ? "uais-pilot-close-" : "uais-pilot-") + run);
const report = path.join(dir,"state.json");
let step = "arguments", substep = "inputs", lock, browser, state, lastHttp, lastUi, lastReason, retryAfter, ownerActor;
const pageStudents=new WeakMap();
const pageNetwork=new WeakMap();
const roomTimings=[];
const credentialScheme="uais-production-pilot-hmac-v1";
let authAttempt;
let confirmedCloseSession;
const idleLimitMs=100_000;
let watchdog, progressAt=0, lastReceiptResult;
function unlockOwnedRun(){
  if(lock&&fs.existsSync(lock)&&fs.readFileSync(lock,"utf8")===String(process.pid))fs.unlinkSync(lock);
}
function stopHungRun(label){
  try {
    if(state&&lock&&fs.existsSync(lock)&&fs.readFileSync(lock,"utf8")===String(process.pid))receipt("stalled:"+label);
    status("STALLED phase="+step+" substep="+substep+" student="+diagnosticStudent+" idleMs="+Math.round(performance.now()-progressAt)+" cause="+label);
  } finally {
    try{unlockOwnedRun();}finally{process.exit(75);}
  }
}
// Run this timer independently of the browser transport. Only genuine stage
// transitions reset it; background network events and polling do not.
function progress(){
  clearTimeout(watchdog);progressAt=performance.now();
  watchdog=setTimeout(()=>stopHungRun("no-progress"),idleLimitMs);
}
let diagnosticPage, diagnosticStudent=0, authExchange="none", lastExchange="none";
function pagePath(value) {
  const pathname = new URL(value,origin).pathname;
  return ["/login","/first-login","/teaching","/courses","/student-dashboard","/learning","/learning/classroom"].includes(pathname)
    ? pathname : pathname.startsWith("/teaching/") ? "/teaching/[resource]" : "other";
}
function mark(label,page,student=pageStudents.get(page)??diagnosticStudent) {
  progress();substep=label;diagnosticPage=page;diagnosticStudent=student;
  lastHttp=undefined;lastReason=undefined;lastExchange="none";retryAfter=undefined;
  const route=page&&!page.isClosed()?pagePath(page.url()):"none";
  status("STEP phase="+step+" substep="+label+" student="+student+" path="+route);
  if(state)receipt("in-progress");
}
async function formType(page) {
  if(!page||page.isClosed())return "unavailable";
  try {
    return await timed(page.evaluate(()=>{
      if(document.querySelector('form input[autocomplete="new-password"]'))return "first-password";
      if(document.querySelector('form input[type="password"]'))return "login";
      if(document.querySelector('[data-uais-manual-invite-entry]'))return "class-invite";
      if(document.querySelector('[data-uais-real-learning-dashboard]'))return "student-dashboard";
      if(document.querySelector('form'))return "other-form";
      return "no-form";
    }),2500);
  }catch{return "unavailable";}
}
const sameActor=(a,b)=>typeof a==="string" && typeof b==="string" && a.trim().length>0 && a.trim().toLowerCase()===b.trim().toLowerCase();
const safeReasons = new Set([
  "teacher-role-required","teacher-course-owner-required","teacher-classroom-access-required","classroom-access-denied",
  "teacher-app-session-required","teacher-auth-session-required","student-session-required","classroom-session-required",
  "classroom-session-not-found","classroom-groups-disabled","classroom-groups-required","classroom-group-unavailable",
  "database-accounts-provider-required","roster-csv-invalid","roster-unavailable","roster-action-invalid",
  "classroom-database-required","password-setup-expired","invite-code-disabled","invite-code-expired","invite-code-at-capacity",
  "student-course-membership-required","classroom-live-unavailable","same-origin-required","live-session-already-active",
  "live-published-activity-required","live-published-question-required","live-stage-changed","course-records-closed",
  "course-create-failed","teacher-ai-ownership-merge-failed","teacher-course-auth-required","account-or-password-invalid",
  "login-credentials-invalid","app-session-signing-secret-missing","app-session-signing-secret-weak",
  "password-setup-unavailable","password-must-differ-from-initial","password-length-12-128",
  "password-setup-required","initial-credential-reissue-denied","password-setup-expired","json-required",
  "password-required","app-auth-provider-unavailable","classroom-account-request-invalid"
]);
async function noteHttp(r) {
  lastHttp=r.status(); lastReason=undefined;retryAfter=undefined;
  if(r.ok())return;
  const raw=r.headers()["retry-after"];
  if(typeof raw==="string"&&/^\d{1,6}$/.test(raw)) retryAfter=Number(raw);
  let body;try{body=await jsonBody(r);}catch{}
  const code=body?.reasonCode||body?.access?.reasonCode;
  lastReason=typeof code==="string"&&/^[a-z][a-z0-9-]{2,72}$/.test(code)&&safeReasons.has(code)?code:"unmapped-refusal";
}
const pending = new Map();
const courseName = "UAIS 合成课堂验收 " + run;
const className = "验收测试班 " + run;
const names = ["验收学生甲","验收学生乙"];
// A separate prefix prevents this workflow from trying any credential on
// older test accounts whose passwords were random, or on real learners.
const actors = names.map((_,i)=>"pilot2-" + run + "-" + (i+1));
function studentPassword(index) {
  requireFact(actors[index] && state.courseId && state.classId && state.credentialScheme===credentialScheme);
  const scope=JSON.stringify([credentialScheme,origin,run,state.courseId,state.classId,actors[index]]);
  return crypto.createHmac("sha256",teacherPassword).update(scope).digest("base64url");
}
const packagePath = path.resolve(__dirname,"../../data/classroom-lessons/02-induction.json");
const material = JSON.parse(fs.readFileSync(packagePath,"utf8"));
const baseLessonTitle = material.studentContent.title;
const question = material.studentContent.questions.find(q=>q.id==="proof-direction");
const synthetic = {
  initial:"我们检查这个证明从 P(k+1) 出发，反向推出 P(k)。",
  revision:"归纳步骤应由 P(k) 推出 P(k+1)，需要检验前向蕴含。",
  conclusion:"反向蕴含不足以证明全称结论。例如 n≤1 的命题满足反向条件，但 n=2 不成立。",
  guidance:"请画出推理的箭头，再说明修订理由。",
};
const hostRetries = new Set();
const status = message => fs.writeSync(1,message+"\n");
const requireFact = (ok) => { if(!ok) throw Error("acceptance assertion"); };
const btn = (p,name) => p.getByRole("button",{name,exact:true});
const getURL = (p,q) => origin+p+(q?"?"+new URLSearchParams(q):"");
const noResult=Symbol("timeout");
async function timed(promise,ms){
  const result=await bounded(promise,ms,noResult);
  if(result===noResult)throw Error("bounded operation timeout");
  return result;
}
const jsonBody=r=>timed(r.json(),10000);
const checked = async r => {await noteHttp(r);requireFact(r.ok());return jsonBody(r);};
const latched = async (page,pathname,click,predicate,readback) => {
  const result=page.waitForResponse(r=>new URL(r.url()).origin===origin && new URL(r.url()).pathname===pathname &&
    r.request().method()!=="GET" && (!predicate || predicate(r.request().postDataJSON())),{timeout:45000});
  result.catch(()=>{});
  let response;
  try{
    await timed(click(),25000);
    response=await timed(result,45000);
  }catch(error){
    if(!readback)throw error;
    // A lost UI acknowledgement may still have persisted this exact synthetic
    // action. Verify it in the authenticated room; never send a duplicate.
    mark("reconcile-unconfirmed-ui-action",page);
    await until(readback,15000);
    return;
  }
  if(!readback){
    // Only one-time initial credentials require the actual mutation response.
    const action=response.request().postDataJSON()?.action;
    requireFact(pathname===rosterPath() && ["import","reissue"].includes(action));
    return checked(response);
  }
  await noteHttp(response);
  requireFact(response.ok());
  mark("verify-ui-action-readback",page);
  await until(readback,15000);
};
function save(){
  const scratch=path.join(dir,"state-"+crypto.randomUUID());
  fs.writeFileSync(scratch,JSON.stringify(state),{mode:0o600,flag:"wx"});
  fs.renameSync(scratch,report);
}
function openState() {
  requireFact(process.argv.slice(2).every(arg=>arg==="--finish-interrupted") && (finishInterrupted ? /^e2e[0-9]+$/.test(closeRun) && !restoreRun : !closeRun));
  requireFact(teacherAccount && teacherPassword && /^[0-9a-f]{40}$/i.test(expected||"") && /^[a-z0-9]{8,24}$/.test(run));
  process.umask(0o077);
  try {fs.mkdirSync(dir,{mode:0o700});} catch(e) {if(e.code!=="EEXIST")throw e;}
  const d=fs.lstatSync(dir);
  requireFact(d.isDirectory() && !d.isSymbolicLink() && (d.mode&0o077)===0 && d.uid===process.getuid());
  lock=path.join(dir,"running.lock");
  if(fs.existsSync(lock)){
    const pid=Number(fs.readFileSync(lock,"utf8")); requireFact(Number.isInteger(pid)&&pid>0);
    try{process.kill(pid,0);throw Error("active");}catch(e){if(e.code!=="ESRCH")throw e;}
    fs.unlinkSync(lock);
  }
  fs.writeFileSync(lock,String(process.pid),{mode:0o600,flag:"wx"});
  requireFact(!fs.existsSync(report)||(!fs.lstatSync(report).isSymbolicLink()&&(fs.statSync(report).mode & 0o077)===0));
  const teacherFingerprint=crypto.createHash("sha256").update(teacherAccount).digest("hex");
  state=fs.existsSync(report)?JSON.parse(fs.readFileSync(report,"utf8")):{
    run,sha:expected,owner:teacherFingerprint,credentialScheme,submissions:{},passes:[]};
  requireFact(state.run===run && state.sha===expected && state.owner===teacherFingerprint && state.credentialScheme===credentialScheme);
  save();
}
function receipt(result) {
  const previous=lastReceiptResult;lastReceiptResult=result;
  const safe = { origin, expectedCommit:expected, publicHealthPrefix:expected.slice(0,7), run,
    synthetic:true, students:2, groups:1, roomEntry:roomTimings, result, checkedAt:new Date().toISOString(), progress:{phase:step,substep,student:diagnosticStudent,exchange:lastExchange,status:lastHttp,reason:lastReason,auth:authExchange}, completed:[...state.passes] };
  if(result.startsWith("stalled:")||result.startsWith("blocked:")){
    safe.diagnostic={previousResult:previous, idleMs:Math.round(performance.now()-progressAt),
      network:diagnosticPage?pageNetwork.get(diagnosticPage):undefined,authAttempt,
      path:diagnosticPage&&!diagnosticPage.isClosed()?pagePath(diagnosticPage.url()):"none"};
  }
  if(finishInterrupted) safe.mode="finish-interrupted";
  const tmp=path.join(dir,"receipt-"+crypto.randomUUID());
  fs.writeFileSync(tmp,JSON.stringify(safe,null,2),{mode:0o600,flag:"wx"});
  fs.renameSync(tmp,path.join(dir,"receipt.json"));
}
function passed(phase) {
  progress();if(!state.passes.includes(phase)){state.passes.push(phase);save();}
  receipt("in-progress");status("PASS "+phase);
}
async function read(page, pathname, params) {
  const r=await timed(page.request.get(getURL(pathname,params),{maxRedirects:0,timeout:20000}),25000);
  return checked(r);
}
async function health(page){
  const h=await read(page,"/healthz");
  requireFact(h.service==="uais" && h.status==="ok" && h.checks?.database==="ok" && h.checks?.migrations==="ok" &&
    h.gitCommitSha?.toLowerCase()===expected.slice(0,7).toLowerCase());
}
async function context(phone=false){
  const c=await browser.newContext({baseURL:origin,locale:"zh-CN",viewport:phone?{width:390,height:844}:{width:1440,height:1000},serviceWorkers:"block",ignoreHTTPSErrors:false,acceptDownloads:false});
  // Match the successful classroom rehearsal; this only sets the language preference.
  await c.addCookies([{name:"uais-locale",value:"zh-CN",url:origin}]);
  c.on("page", page=>{
    const counts={scriptOk:0,scriptHttpError:0,scriptFailed:0,runtimeErrors:0,liveStatuses:[],liveTransportFailures:0};
    pageNetwork.set(page,counts);
    page.on("pageerror",()=>{counts.runtimeErrors++;});
    page.on("response",r=>{
      const u=new URL(r.url());
      if(u.origin===origin&&u.pathname==="/api/classroom/live") {
        counts.liveStatuses.push({method:r.request().method()==="GET"?"read":"write",group:u.searchParams.has("groupId"),status:r.status()});
        if(counts.liveStatuses.length>10)counts.liveStatuses.shift();
      }
      if(r.request().resourceType()==="script") {if(r.status()>=400)counts.scriptHttpError++;else counts.scriptOk++;}});
    page.on("requestfailed",r=>{if(r.resourceType()==="script")counts.scriptFailed++;const u=new URL(r.url());if(u.origin===origin&&u.pathname==="/api/classroom/live") counts.liveTransportFailures++;});
  });
  c.setDefaultTimeout(20000);
  await c.route("**/*",async route=>{
    const req=route.request(),u=new URL(req.url());
    if(!["data:","blob:"].includes(u.protocol)&&u.origin!==origin)return route.abort();
    if(finishInterrupted && !["GET","HEAD","OPTIONS"].includes(req.method())){
      if(req.method()!=="POST" || !["/api/auth/app-session","/api/classroom/live"].includes(u.pathname))return route.abort();
      const body=req.postDataJSON();
      const login=step==="teacher-authentication" && u.pathname==="/api/auth/app-session" && body?.account===teacherAccount;
      const end=step==="close-interrupted" && confirmedCloseSession && u.pathname==="/api/classroom/live" &&
        body?.action==="end" && body.courseId===state.courseId && body.classId===state.classId &&
        body.sessionId===confirmedCloseSession && !body.groupId;
      if(!login&&!end){lastUi="unrelated-write-blocked";return route.abort();}
      if(end)confirmedCloseSession=undefined;
      return route.continue();
    }
    if(!["GET","HEAD","OPTIONS"].includes(req.method())&&u.pathname.startsWith("/api/")){
      const p=u.pathname;
      const course=state.courseId, cls=state.classId, activity=state.activityId;
      const permits= p==="/api/auth/app-session" || p==="/api/auth/first-password" ||
        (p==="/api/teaching/courses" && step==="create-course" && req.postDataJSON()?.name===courseName && !state.courseId) ||
        (course && ((p==="/api/teaching/courses/"+course+"/classes" && req.postDataJSON()?.className===className && !state.classId) ||
          (p===rosterPath() && cls) ||
          (p==="/api/teaching/courses/"+course+"/groups/auto-split" && cls && req.postDataJSON()?.classId===cls) ||
          (p==="/api/teaching/courses/"+course+"/lessons" && step==="publish") ||
          (state.lessonKey && p==="/api/teaching/courses/"+course+"/lessons/"+state.lessonKey+"/publish" && step==="publish"))) ||
        (cls && p==="/api/teaching/classes/"+cls+"/memberships/approve") ||
        (state.invite && p==="/api/teaching/invite-codes/"+state.invite+"/join") ||
        (activity && p.startsWith("/api/learning/activities/"+activity+"/")) ||
        (Object.values(state.submissions).some(id=>p==="/api/teaching/submissions/"+id+"/decision")) ||
        (p==="/api/classroom/live" && course && cls && req.postDataJSON()?.courseId===course && req.postDataJSON()?.classId===cls &&
          (!req.postDataJSON()?.sessionId || req.postDataJSON().sessionId===state.sessionId)) ||
        (p==="/api/learning-records/events" && course && JSON.stringify(req.postDataJSON()).includes(course));
      if(!permits){lastUi="unrelated-write-blocked";return route.abort();}
    }
    return route.continue();
  });
  return c;
}
// Inspect handlers and controlled-field state only as booleans. No input value
// ever crosses this diagnostic boundary. React attaches these props when it
// binds events to the actual form and its inputs during hydration.
function authFormState({kind,filled}) {
  const marker=kind==="login"?'input[autocomplete="username"]':'input[autocomplete="new-password"]';
  const form=document.querySelector(marker)?.form;
  const props=node=>node && node[Object.keys(node).find(key=>key.startsWith("__reactProps$"))];
  if(!form || typeof props(form)?.onSubmit!=="function")return false;
  const inputs=[...form.querySelectorAll("input")].filter(el=>["username","current-password","new-password"].includes(el.autocomplete));
  if(inputs.length!==2 || inputs.some(el=>typeof props(el)?.onChange!=="function"))return false;
  return !filled || (form.checkValidity() && inputs.every(el=>el.value.length>0 && props(el).value===el.value) &&
    (kind==="login" || inputs[0].value===inputs[1].value));
}
async function readyAuth(page,kind,filled=false){
  await page.waitForFunction(authFormState,{kind,filled},{timeout:35000});
}
function bounded(promise,ms,fallback) {
  let timer;
  return Promise.race([promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(fallback),ms);})]).finally(()=>clearTimeout(timer));
}
async function submitHydratedAuth(page,kind,label) {
  const endpoint=kind==="login"?"/api/auth/app-session":"/api/auth/first-password";
  let observed,notify;
  const started=new Promise(ok=>{notify=ok;});
  authAttempt={kind,clicks:0,requests:0,response:"none"};
  const watch=req=>{
    const u=new URL(req.url());
    if(u.origin!==origin || u.pathname!==endpoint || req.method()!=="POST")return;
    authAttempt.requests++;
    if(!observed){observed=req;notify(req);}
  };
  page.on("request",watch);
  try {
    const button=btn(page,label);
    await readyAuth(page,kind,true);
    authAttempt.clicks++; await button.click();
    await bounded(started,5000,null);
    if(!observed){
      // A request with no response must never buy another login/credential
      // rotation. Re-click only a still-valid, enabled, hydrated form.
      requireFact(pagePath(page.url())===(kind==="login"?"/login":"/first-login"));
      await readyAuth(page,kind,true);
      const enabled=await button.isEnabled();
      if(!observed && enabled){authAttempt.clicks++;await button.click();}
    }
    const req=observed || await bounded(started,20000,null);
    if(!req){lastUi="auth-request-not-issued";throw Error("missing auth request");}
    const r=await bounded(req.response(),45000,null);
    if(!r){lastUi="auth-request-without-response";throw Error("missing auth response");}
    authAttempt.response=String(r.status());
    return r;
  }finally {page.removeListener("request",watch);}
}
async function authDiagnostics(page) {
  if(!page||page.isClosed()||!authAttempt)return;
  const ui=await timed(page.evaluate(()=>{
    const form=document.querySelector('form input[autocomplete="username"],form input[autocomplete="new-password"]')?.form;
    return {ready:["loading","interactive","complete"].includes(document.readyState)?document.readyState:"unknown",
      online:navigator.onLine, visibility:document.visibilityState,
      hasGroupRegion:!!document.querySelector('section[aria-label="本组讨论"],section[aria-label="Group discussion"]'),
      formPresent:!!form, invalid:form?!!form.querySelector(":invalid"):false,
      fieldsPopulated:form?[...form.querySelectorAll("input")].filter(el=>el.type!=="checkbox").every(el=>el.value.length>0):false,
      alert:!!document.querySelector('[role="alert"]'), submitDisabled:!!form?.querySelector('button[type="submit"]:disabled')};
  }),2500).catch(()=>({unavailable:true}));
  const health=await timed(page.request.get(origin+"/healthz",{timeout:4000,maxRedirects:0}).then(async r=>{
    const b=await jsonBody(r).catch(()=>({}));
    return {status:r.status(),databaseOK:b.checks?.database==="ok",migrationsOK:b.checks?.migrations==="ok",commitMatch:b.gitCommitSha===expected.slice(0,7)};
  }),5500).catch(()=>({unavailable:true}));
  status("AUTH_DIAGNOSTIC "+JSON.stringify({authAttempt,ui,network:pageNetwork.get(page),health}));
}
async function login(page,account,password,from){
  authAttempt={kind:"login",clicks:0,requests:0,response:"none"};
  mark("open-login",page);
  await page.goto(getURL("/login",{from}),{waitUntil:"domcontentloaded"});
  mark("wait-interactive-login",page);await readyAuth(page,"login");
  // Use the public control while the fields are still empty. Its round trip is
  // an observable React state transition, independent of the form-props check.
  await btn(page,"显示密码").click();
  await expect(btn(page,"隐藏密码")).toBeVisible();
  await btn(page,"隐藏密码").click();
  await expect(btn(page,"显示密码")).toBeVisible();
  mark("fill-login-account",page);
  await page.getByLabel("账号或邮箱",{exact:true}).fill(account);
  mark("fill-login-password",page);
  await page.getByLabel("密码",{exact:true}).fill(password);
  mark("submit-and-inspect-login",page);
  const r=await submitHydratedAuth(page,"login","立即登录");
  lastExchange="login";await noteHttp(r);
  let result;try{result=await jsonBody(r);}catch{}
  authExchange=result?.status==="password-setup-required"?"setup-required":result?.status==="ok"?"signed-in":r.ok()?"response-released":"refused";
  status("AUTH exchange=login status="+r.status()+" result="+authExchange);
  receipt("in-progress");
  return r.ok();
}
async function openTeacher(t){
  requireFact(await login(t,teacherAccount,teacherPassword,"/teaching"));
  await expect(t.getByRole("combobox",{name:/^课堂课程/})).toBeVisible({timeout:35000}).catch(async ()=>{
    // A teacher with zero courses sees the creation button instead.
    await expect(btn(t,"创建课堂课程")).toBeVisible();
  });
}
async function teaching(t,tab) {
  await t.goto(getURL("/teaching",{courseId:state.courseId,...(state.classId?{classId:state.classId}:{})}));
  const selector=t.getByRole("combobox",{name:/^课堂课程/});
  mark("select-exact-owned-course",t);
  // The normal course selector establishes the target even before its first class exists.
  await selector.selectOption({value:state.courseId},{timeout:45000});
  await expect(selector).toHaveValue(state.courseId);
  if(state.classId){
    const cls=t.getByRole("combobox",{name:/^当前班级/});
    await cls.selectOption({value:state.classId},{timeout:45000});
    await expect(cls).toHaveValue(state.classId);
  }
  await btn(t,tab).click();
}
async function provision(t) {
  step="create-course";
  const courses=await read(t,"/api/teaching/courses");
  substep="verify-teacher-role";
  requireFact(courses.receipt?.action==="list-courses" && typeof courses.receipt.actorId==="string" && courses.receipt.actorId.trim());
  ownerActor=courses.receipt.actorId;
  substep="owned-course-readback";
  const owned=courses.courses.filter(c=>c.courseName===courseName && sameActor(c.ownerTeacherId,ownerActor));
  requireFact(owned.length<=1);
  if(restoreRun) requireFact(owned.length===1);
  if(!state.courseId && !owned.length){
    await btn(t,"创建课堂课程").click();
    const d=t.getByRole("dialog");
    for(const [id,value] of Object.entries({"new-course-name":courseName,"new-course-instructor":"课堂验收教师","new-course-unit":"UAIS 合成课堂验收","new-course-department":"数学教育"}))
      await d.locator("#"+id).fill(value);
    substep="submit-new-course";
    await latched(t,"/api/teaching/courses",()=>btn(d,"完成").click(),payload=>payload.name===courseName,async()=>{
      const view=await read(t,"/api/teaching/courses");
      requireFact(view.receipt?.action==="list-courses" && sameActor(view.receipt.actorId,ownerActor));
      const matches=view.courses.filter(c=>c.courseName===courseName && sameActor(c.ownerTeacherId,ownerActor));
      requireFact(matches.length<=1);
      if(!matches[0]?.courseId)return false;
      state.courseId=matches[0].courseId;return true;
    });save();
  }else {
    requireFact(owned.length===1 && (!state.courseId||state.courseId===owned[0].courseId));state.courseId=owned[0].courseId;save();
  }
  step="create-class";
  const classes=(await read(t,"/api/teaching/courses")).classes.filter(c=>c.courseId===state.courseId);
  requireFact(classes.length<=1 && classes.every(c=>c.className===className && sameActor(c.ownerTeacherId,ownerActor)));
  if(!classes.length){
    requireFact(!state.classId);
    await teaching(t,"学生与班级");await btn(t,"创建班级").click();
    await t.getByLabel("班级名称",{exact:true}).fill(className);
    substep="submit-new-class";
    await latched(t,"/api/teaching/courses/"+state.courseId+"/classes",()=>btn(t.getByRole("dialog"),"完成").click(),p=>p.className===className,async()=>{
      const view=await read(t,"/api/teaching/courses");
      const classes=view.classes.filter(c=>c.courseId===state.courseId);
      requireFact(classes.length<=1);
      if(!classes.length)return false;
      const c=classes[0];requireFact(c.className===className && sameActor(c.ownerTeacherId,ownerActor) && c.invitationCode);
      state.classId=c.classId;state.invite=c.invitationCode;return true;
    });
  }else {
    requireFact(!state.classId||classes[0].classId===state.classId);
    state.classId=classes[0].classId;state.invite=classes[0].invitationCode;
  }
  requireFact(state.courseId&&state.classId&&state.invite);save();passed("dedicated-course-class");
  step="publish";
  const base="/api/teaching/courses/"+state.courseId+"/lessons";
  let lessons=(await read(t,base)).lessons;
  requireFact(lessons.length<=1 && lessons.every(l=>l.title===baseLessonTitle));
  await teaching(t,"课时与任务");
  if(restoreRun && lessons.length) requireFact([0,1].includes(lessons[0].latestVersion));
  if(!lessons.length){
    await t.getByLabel("选择课时 JSON 文件",{exact:true}).setInputFiles(packagePath);
    await latched(t,base,()=>btn(t,"确认导入有效课时").click(),undefined,async()=>{
      const rows=(await read(t,base)).lessons;
      requireFact(rows.length<=1);
      return rows.length===1 && rows[0].title===baseLessonTitle && rows[0].latestVersion===0;
    });
    lessons=(await read(t,base)).lessons;
  }
  requireFact(lessons.length===1 && lessons[0].title===baseLessonTitle);
  state.lessonKey=lessons[0].lessonKey;save();
  if(lessons[0].latestVersion===0){
    await btn(t.locator("article").filter({has:t.getByRole("heading",{name:baseLessonTitle,exact:true})}),"编辑课时").click();
    await btn(t,"预览学生视图").click();
    await latched(t,base+"/"+state.lessonKey+"/publish",()=>btn(t,"确认发布课时与所选任务").click(),undefined,async()=>{
      const list=(await read(t,"/api/classroom/live",{...liveBase(),choices:"1"})).choices;
      requireFact(list.length<=1);
      return list.length===1 && list[0].lessonKey===state.lessonKey && list[0].version===1 && list[0].questions.some(q=>q.id===question.id && q.prompt===question.prompt);
    });
  }
  const choices=(await read(t,"/api/classroom/live",{courseId:state.courseId,classId:state.classId,choices:"1"})).choices;
  requireFact(choices.length===1 && choices[0].lessonKey===state.lessonKey && choices[0].questions.some(q=>q.id===question.id&&q.prompt===question.prompt));
  requireFact(!state.activityId||state.activityId===choices[0].activityId);state.activityId=choices[0].activityId;save();passed("published-exact-lesson");
}
function rosterPath(){return "/api/teaching/courses/"+state.courseId+"/classes/"+state.classId+"/roster";}
async function provisionAccounts(t){
  step="prepare-accounts";
  await teaching(t,"学生与班级");
  const roster=(await read(t,rosterPath())).accounts;
  requireFact(roster.every(a=>actors.includes(a.account)));
  if(restoreRun && roster.length && !state.importIntent) {
    // GET /roster selects rows by course, class AND the authenticated provisioning teacher.
    // The new scheme has a distinct test-only account namespace. Active accounts
    // use normal sign-in only; the authenticated teacher can reissue unactivated ones.
    mark("verify-resumable-scoped-roster",t,0);
    const expectedPair=actors.every((a,i)=>roster.filter(r=>r.account===a&&r.displayName===names[i]).length===1);
    requireFact(roster.length===2 && expectedPair && roster.every(r=>typeof r.activated==="boolean"));
    const entries=(await read(t,"/api/teaching/courses")).memberships.filter(m=>m.classId===state.classId);
    requireFact(entries.every(m=>actors.includes(m.studentId)));
    state.importIntent=true;save();
    passed("recovered-owned-hmac-synthetic-pair");
  }
  if(restoreRun && roster.length) requireFact(roster.length===2);
  if(!roster.length){
    const csv="account,displayName\n"+actors.map((a,i)=>a+","+names[i]).join("\n");
    await t.getByLabel("选择名单 CSV",{exact:true}).setInputFiles({name:"synthetic.csv",mimeType:"text/csv",buffer:Buffer.from(csv)});
    substep="preview-synthetic-accounts";
    await latched(t,rosterPath(),()=>btn(t,"预览名单").click(),b=>b.action==="preview",async()=>{
      const rows=t.getByRole("region",{name:"学生账号与首次登录",exact:true}).locator("tbody tr");
      if(await rows.count()!==2)return false;
      const cells=await rows.evaluateAll(rs=>rs.map(row=>[...row.querySelectorAll("td")].map(cell=>cell.textContent)));
      return actors.every((account,i)=>cells.filter(([a,n,kind])=>a===account && n===names[i] && kind==="新增").length===1);
    });
    state.importIntent=true;save();
    substep="import-two-synthetic-accounts";
    const b=await latched(t,rosterPath(),()=>btn(t,"确认创建学生账号").click(),b=>b.action==="import");
    requireFact(b.createdCount===2 && b.credentials.length===2);
    for(const cred of b.credentials){requireFact(actors.includes(cred.account));pending.set(cred.account,cred.initialPassword);}
    await btn(t,"清除本次凭据").click();
  }else requireFact(state.importIntent&&roster.length===2);
}
async function enterStudent(t,i) {
  diagnosticStudent=i+1;authExchange="none";
  mark("read-scoped-student-status",t);
  const a=actors[i],from="/courses?invite="+encodeURIComponent(state.invite);
  const roster=(await read(t,rosterPath())).accounts, own=roster.find(r=>r.account===a);
  requireFact(own && own.displayName===names[i] && roster.length===2 && roster.every(r=>actors.includes(r.account)));
  requireFact(typeof own.activated==="boolean");
  mark("open-student-browser",t);
  const c=await context(i===1),p=await c.newPage();pageStudents.set(p,i+1);
  if(!own.activated){
    if(!pending.has(a)){
      mark("locate-owned-unactivated-row",t);
      requireFact(state.importIntent);
      const panel=t.getByRole("region",{name:"学生账号与首次登录",exact:true});
      const row=panel.locator("li").filter({hasText:a});
      await expect(row).toHaveCount(1);
      mark("request-scoped-credential-reissue",t);
      await row.getByRole("button",{name:"补发初始凭据",exact:true}).click();
      mark("confirm-scoped-credential-reissue",t);
      const body=await latched(t,rosterPath(),()=>row.getByRole("button",{name:/确认/}).click(),b=>b.action==="reissue"&&b.account===a);
      requireFact(body.credentials?.length===1&&body.credentials[0].account===a);pending.set(a,body.credentials[0].initialPassword);
      mark("clear-one-time-credential-display",t);
      await btn(t,"清除本次凭据").click();
    }
    requireFact(await login(p,a,pending.get(a),from));pending.delete(a);
    mark("wait-first-login-route",p);
    await p.waitForURL(url=>url.origin===origin&&url.pathname==="/first-login",{timeout:35000});
    mark("wait-first-password-form",p);
    await expect(p.getByRole("heading",{name:"设置你的学习账号密码",exact:true})).toBeVisible();
    authAttempt={kind:"first-password",clicks:0,requests:0,response:"none"};
    mark("wait-interactive-first-password",p);await readyAuth(p,"first-password");
    mark("fill-new-password",p);
    await p.getByLabel("新密码",{exact:true}).fill(studentPassword(i));
    mark("confirm-new-password",p);
    await p.getByLabel("再次输入新密码",{exact:true}).fill(studentPassword(i));
    mark("submit-first-password",p);
    const r=await submitHydratedAuth(p,"first-password","设置密码并进入课程");
    lastExchange="first-password";await noteHttp(r);
    status("AUTH exchange=first-password status="+r.status()+" reason="+(lastReason||"none"));
    requireFact(r.ok());authExchange="first-password-accepted";receipt("in-progress");
    mark("confirm-activation-readback",p);
    const updated=(await read(t,rosterPath())).accounts.find(r=>r.account===a);
    requireFact(updated?.activated===true);
    passed("student-"+(i+1)+"-activated");
  }else{
    requireFact(await login(p,a,studentPassword(i),from));
  }
  mark("wait-class-invite-route",p);
  await p.waitForURL(url=>url.origin===origin&&url.pathname==="/courses",{timeout:35000});
  mark("check-student-membership",p);
  const db=await read(p,"/api/teaching/courses");
  requireFact(db.receipt?.action==="list-student-courses" && sameActor(db.receipt.actorId,a));
  const membership=db.memberships.find(m=>m.classId===state.classId && m.courseId===state.courseId);
  if(!membership){
    mark("submit-own-invite",p);
    await latched(p,"/api/teaching/invite-codes/"+state.invite+"/join",()=>btn(p,"申请加入班级").click(),undefined,async()=>{
      const v=await read(p,"/api/teaching/courses");
      requireFact(v.receipt?.action==="list-student-courses"&&sameActor(v.receipt.actorId,a));
      return v.memberships.filter(m=>m.courseId===state.courseId&&m.classId===state.classId&&["approved","pending-teacher-review"].includes(m.membershipStatus)).length===1;
    });
  }else requireFact(["pending-teacher-review","approved"].includes(membership.membershipStatus));
  passed("student-"+(i+1)+"-entered-invite-flow");
  return p;
}

async function approveAndGroup(t,students){
  step="approve-and-group";
  const info=await read(t,"/api/teaching/courses");
  const roster=info.memberships.filter(m=>m.classId===state.classId);
  requireFact(roster.length===2&&roster.every(m=>actors.includes(m.studentId)));
  const pendingCount=roster.filter(m=>m.membershipStatus==="pending-teacher-review").length;
  if(pendingCount){
    await teaching(t,"学生与班级");await btn(t,"查看与审批名单").click();
    await btn(t,"批准"+className+"的全部 "+pendingCount+" 条待审批申请").click();
    await latched(t,"/api/teaching/classes/"+state.classId+"/memberships/approve",()=>btn(t,"确认批准").click(),undefined,async()=>{
      const rows=(await read(t,"/api/teaching/courses")).memberships.filter(m=>m.courseId===state.courseId&&m.classId===state.classId);
      return rows.length===2 && actors.every(a=>rows.some(m=>m.studentId===a&&m.membershipStatus==="approved"));
    });
  }
  const b={courseId:state.courseId,classId:state.classId};await teaching(t,"现场课堂");
  let view=await read(t,"/api/classroom/live",b);
  requireFact(view.groupsEnabled);
  if(!state.groupId && view.unassigned.length===2){
    requireFact(view.unassigned.every(s=>actors.includes(s.account)));
    await latched(t,"/api/teaching/courses/"+state.courseId+"/groups/auto-split",()=>btn(t,"将本班未分组学生按三人分组").click(),body=>body.classId===state.classId,async()=>{
      const groups=(await read(t,"/api/teaching/courses")).learningGroups.filter(g=>g.courseId===state.courseId&&g.classId===state.classId);
      return groups.length===1 && groups[0].members.length===2 && actors.every(a=>groups[0].members.some(m=>m.studentId===a));
    });
  }
  view=await read(t,"/api/classroom/live",b);
  requireFact(view.groups.length===1 && view.groups[0].members===2 && view.unassigned.length===0);
  requireFact(!state.groupId || state.groupId===view.groups[0].id);state.groupId=view.groups[0].id;save();
  for(const p of students) { await p.bringToFront();mark("wait-approved-class-card",p);await expect(p.locator("[data-uais-plaza-membership]").filter({hasText:className}).getByRole("link",{name:"进入学习",exact:true})).toBeVisible({timeout:30000}); }
  passed("two-approved-students-one-group");
}
const liveBase = ()=>({courseId:state.courseId,classId:state.classId});
const liveScope = ()=>({...liveBase(),sessionId:state.sessionId,groupId:state.groupId});
const unitPath = ()=>"/api/learning/courses/"+state.courseId+"/units/"+state.lessonKey;
const personal = ()=>"/learning?"+new URLSearchParams({...liveBase(),lessonKey:state.lessonKey,activityId:state.activityId});
const room = p=>read(p,"/api/classroom/live",liveScope());
async function until(check,limit=55000) {
  const end=Date.now()+limit;
  while(Date.now()<end){if(await timed(check(),Math.max(1,end-Date.now())))return;await new Promise(r=>setTimeout(r,Math.min(1200,Math.max(0,end-Date.now()))));}
  throw Error("timeout");
}
async function enterLive(t,students){
  step="start-exact-question";
  const now=await read(t,"/api/classroom/live",liveBase());
  if(!now.session){
    requireFact(!state.sessionId);
    substep="select-published-lesson";
    const lesson=t.getByRole("combobox",{name:/本班已发布的课时/});
    const option=lesson.getByRole("option").filter({hasText:baseLessonTitle});
    await expect(option).toHaveCount(1);
    await lesson.selectOption({label:await option.innerText()});
    substep="select-class-task-and-question";
    await t.getByRole("combobox",{name:"本节任务",exact:true}).selectOption(state.activityId);
    await t.getByRole("combobox",{name:"小组讨论题",exact:true}).selectOption(question.id);
    substep="submit-start";
    await latched(t,"/api/classroom/live",()=>btn(t,"开始上课").click(),b=>b.action==="start"&&b.questionId===question.id&&b.activityId===state.activityId,async()=>{
      const session=(await read(t,"/api/classroom/live",liveBase())).session;
      if(!session)return false;
      requireFact(session.status==="active" && session.courseId===state.courseId&&session.classId===state.classId&&session.lessonKey===state.lessonKey&&session.activityId===state.activityId&&session.questionId===question.id&&session.brief===question.prompt);
      state.sessionId=session.id;return true;
    });save();
  }else{
    requireFact(now.session.activityId===state.activityId&&now.session.questionId===question.id&&(!state.sessionId||state.sessionId===now.session.id));
    state.sessionId=now.session.id;save();
  }
  const verified=await room(t);
  requireFact(verified.session.brief===question.prompt&&verified.group.id===state.groupId);
  for(const p of students) await enterGroupFromCourse(p,verified.session.status);
  passed("exact-question-open-on-two-devices");
}
async function enterGroupFromCourse(p,statusValue){
  await p.bringToFront();
  mark("enter-current-class",p);
  const label=statusValue==="active"?"进入当前课堂":"回看小组课堂";
  const card=p.locator("[data-uais-plaza-membership]").filter({hasText:className});
  const entry=card.getByRole("link",{name:label,exact:true});
  await expect(entry).toBeVisible({timeout:60000});
  mark("confirm-clickable-class-card",p);await entry.click({trial:true,timeout:60000});
  const urlMatches=u=>u.origin===origin && u.pathname==="/learning/classroom" &&
    u.searchParams.get("courseId")===state.courseId && u.searchParams.get("classId")===state.classId &&
    u.searchParams.get("sessionId")===state.sessionId && (!u.searchParams.has("groupId")||u.searchParams.get("groupId")===state.groupId);
  const started=performance.now();
  const timing={student:pageStudents.get(p),status:"pending",reloads:0};
  roomTimings.push(timing);
  // The initial navigation is always a click on the visible, scoped class card.
  mark("click-class-card",p);await entry.click({noWaitAfter:true});
  mark("wait-clicked-classroom-route",p);await p.waitForURL(urlMatches,{timeout:60000});
  mark("check-shared-room",p);
  async function checkServerScope(){
    let groupName;
    await until(async()=>{
      const v=await room(p);
      requireFact(v.role==="student");
      if(!v.session || !v.group) return false;
      requireFact(v.session.id===state.sessionId && v.session.courseId===state.courseId &&
        v.session.classId===state.classId && v.group.id===state.groupId && v.groups?.some(g=>g.id===state.groupId));
      groupName=v.group.name;
      return true;
    },60000);
    return groupName;
  }
  const serverScope=checkServerScope();serverScope.catch(()=>{});
  const region=p.getByRole("region",{name:/^(本组讨论|Group discussion)$/});
  async function visibleUi(){
    await region.waitFor({state:"visible",timeout:60000});
    const lang=await p.locator("html").getAttribute("lang");
    requireFact(typeof lang==="string" && /^(zh|en)(-|$)/i.test(lang));
    const exact=p.getByRole("region",{name:/^zh/i.test(lang)?"本组讨论":"Group discussion",exact:true});
    requireFact(await exact.isVisible());
    return exact;
  }
  // Start timing the UI independently of the credentialed reader; a slow
  // verification query must not inflate a student's click-to-visible latency.
  let scopedRegion;
  try{scopedRegion=await visibleUi();}catch(error){
    // Never reload after a denial, a different group, or an unexpected route.
    // Retrying here reopens only the room already reached via its class card.
    if(error?.name!=="TimeoutError")throw error;
    requireFact(urlMatches(new URL(p.url())));
    await serverScope;
    await p.bringToFront();
    timing.reloads=1;
    mark("retry-same-visible-group-once",p);
    await p.reload({waitUntil:"domcontentloaded",timeout:60000});
    mark("confirm-reopened-classroom-route",p);await p.waitForURL(urlMatches,{timeout:60000});
    mark("wait-reopened-group-region",p);scopedRegion=await visibleUi();
  }
  const latency=Math.round(performance.now()-started);
  mark("verify-visible-group-identity",p);const groupName=await serverScope;
  await expect(scopedRegion.getByRole("heading",{name:groupName,exact:true})).toBeVisible({timeout:60000});
  timing.status="visible-and-verified";timing.clickToVisibleMs=latency;
  receipt("in-progress");status("ROOM student="+timing.student+" clickToVisibleMs="+latency+" reloads="+timing.reloads);
}
async function peerExchange(students){
  step="peer-discussion";
  const messages=["如果从结论往前推，怎样判断它能否覆盖全部自然数？","我先画箭头，再用一个只在起点附近成立的命题检验方向。"];
  for(const [i,author] of students.entries()){
    const peer=students[1-i],message=messages[i];
    mark("focus-peer-author",author);await timed(author.bringToFront(),10000);mark("write-peer-discussion",author);
    const v=await room(author);
    const already=v.group.messages.filter(m=>m.role==="student" && m.author===names[i] && m.text===message);
    requireFact(already.length<=1);
    if(!already.length){
      requireFact(v.session.status==="active" && v.group.stage==="initial");
      await author.getByLabel("小组发言",{exact:true}).fill(message);
      mark("send-peer-message",author);
      await latched(author,"/api/classroom/live",()=>btn(author,"发送发言").click(),
        b=>b.action==="message" && b.groupId===state.groupId && b.text===message,async()=>{
          const saved=await room(author);
          return saved.session?.id===state.sessionId && saved.group?.id===state.groupId &&
            saved.group.messages.filter(m=>m.role==="student" && m.author===names[i] && m.text===message).length===1;
        });
    }
    mark("focus-other-student",peer);await timed(peer.bringToFront(),10000);mark("observe-other-student-message",peer);
    const item=peer.getByRole("list",{name:"讨论记录",exact:true}).getByRole("listitem").filter({has:peer.getByText(message,{exact:true})});
    await expect(item).toHaveCount(1,{timeout:60000});
    mark("verify-peer-message-author",peer);
    await expect(item.getByText(names[i],{exact:true})).toBeVisible({timeout:60000});
  }
  passed("two-way-peer-discussion");
}
const aiRows=p=>p.getByRole("list",{name:"讨论记录",exact:true}).getByRole("listitem").filter({hasText:"数学助教 · AI"});
async function verifyAI(students,n){
  step="real-host-stage-"+n;mark("wait-shared-host-turn",students[0]);
  await until(async()=>{
    const group=(await room(students[0])).group;
    if(group.hostStatus==="failed" && group.messages.filter(m=>m.role==="assistant").length<n) {
      requireFact(group.stage===["initial","revision","conclusion"][n-1]);
      if(hostRetries.has(n)) throw Error("provider-turn-failed");
      hostRetries.add(n);
      // The real host enforces a fifteen-second retry interval. Retry once
      // through its own UI, and keep all synthetic work for a later rerun.
      await new Promise(r=>setTimeout(r,16000));
      mark("retry-host-through-room",students[0]);await btn(students[0],"重试 AI 主持").click();
      await new Promise(r=>setTimeout(r,1500));
      return false;
    }
    return group.messages.filter(m=>m.role==="assistant").length>=n;
  },75000);
  await students[0].bringToFront();mark("verify-host-first-screen",students[0]);await expect(aiRows(students[0]).nth(n-1)).toBeVisible({timeout:25000});
  await students[1].bringToFront();mark("verify-host-second-screen",students[1]);await expect(aiRows(students[1]).nth(n-1)).toBeVisible({timeout:25000});
  const text=await aiRows(students[0]).nth(n-1).innerText();
  requireFact(text===(await aiRows(students[1]).nth(n-1).innerText()) && text.length>10 && !text.includes("演练主持") && !text.includes("暂时不可用"));
  passed("shared-ai-turn-"+n);
}
async function advance(page,stage,label,button){
  await page.bringToFront();
  const group=(await room(page)).group;
  if(group[stage]){requireFact(group[stage]===synthetic[stage]);return;}
  requireFact(group.stage===stage);
  mark("fill-group-stage",page);await page.getByLabel(label,{exact:true}).fill(synthetic[stage]);
  mark("submit-group-stage",page);
  await latched(page,"/api/classroom/live",()=>btn(page,button).click(),
    b=>b.action==="advance"&&b.stage===stage&&b.groupId===state.groupId,async()=>{
      const saved=await room(page);
      return saved.session?.id===state.sessionId && saved.group?.id===state.groupId && saved.group[stage]===synthetic[stage];
    });
}
async function intervention(t,students){
  step="teacher-intervention";
  let v=await room(students[1]);
  const guidanceCount=v.group.messages.filter(m=>m.role==="teacher"&&m.text===synthetic.guidance).length;
  requireFact(guidanceCount<=1);
  if(guidanceCount===0) {
    requireFact(v.session.status==="active");
    await students[1].bringToFront();mark("request-teacher-help",students[1]);if(!v.group.help) await latched(students[1],"/api/classroom/live",()=>btn(students[1],"向教师求助").click(),b=>b.action==="help"&&b.sessionId===state.sessionId&&b.groupId===state.groupId,async()=>{
      const saved=await room(students[1]);
      return saved.session?.id===state.sessionId && saved.group?.id===state.groupId && saved.group.help===true;
    });
    await t.bringToFront();
    const card=t.locator("article").filter({hasText:"正在请求教师帮助"});
    await expect(card).toHaveCount(1,{timeout:30000});
    const page=await t.context().newPage();
    const learn=await card.getByRole("link",{name:"进组指导",exact:true}).getAttribute("href");
    const link=new URL(learn,origin);
    requireFact(link.origin===origin&&link.pathname==="/learning/classroom"&&link.searchParams.get("groupId")===state.groupId&&link.searchParams.get("sessionId")===state.sessionId);
    await page.goto(link.href);await page.getByLabel("小组发言",{exact:true}).fill(synthetic.guidance);
    await latched(page,"/api/classroom/live",()=>btn(page,"发送发言").click(),b=>b.action==="message",async()=>{
      const saved=await room(page);
      return saved.session?.id===state.sessionId && saved.group?.id===state.groupId &&
        saved.group.messages.filter(m=>m.role==="teacher" && m.text===synthetic.guidance).length===1;
    });
    await timed(page.close(),8000);
  }
  v=await room(students[1]);requireFact(v.group.help===false && v.group.messages.filter(m=>m.role==="teacher" && m.text===synthetic.guidance).length===1);
  for(const p of students){await p.bringToFront();mark("verify-teacher-message",p);await expect(p.getByRole("list",{name:"讨论记录"}).getByText(synthetic.guidance,{exact:true})).toBeVisible({timeout:22000});}
  passed("teacher-intervention");
}
async function collaborate(t,students){
  await verifyAI(students,1); await peerExchange(students);
  step="initial-argument";await advance(students[0],"initial","本组初步判断","提交初步判断");
  await verifyAI(students,2);await intervention(t,students);
  step="revised-argument";await advance(students[1],"revision","本组修订","提交修订");
  await verifyAI(students,3);
  step="group-conclusion";await advance(students[0],"conclusion","本组结论","提交小组结论");
  for(const p of students){
    await p.bringToFront();mark("verify-shared-conclusion",p);await expect(p.getByRole("region",{name:"小组成果"}).getByText(synthetic.conclusion,{exact:true})).toBeVisible({timeout:20000});
    const v=await room(p);requireFact(v.group.stage==="done"&&v.group.conclusion===synthetic.conclusion);
  }
  passed("shared-conclusion");
}
async function individual(t,students){
  for(const [i,p] of students.entries()){
    step="individual-submission-"+(i+1);
    const a=actors[i],answer="第 "+(i+1)+" 份合成验收作答。由 P(k) 推出 P(k+1) 才能从起点延伸；我的反例为 n≤1。";
    const feedback="验收反馈 "+(i+1)+"：已识别蕴含方向，请继续核对起点。";
    await p.bringToFront();mark("return-to-individual-task",p);await p.getByRole("link",{name:"返回个人任务",exact:true}).click();
    mark("verify-personal-lesson",p);
    await expect(p.getByRole("heading",{name:baseLessonTitle,exact:true})).toBeVisible();
    async function readUnit(){
      const snap=await read(p,unitPath(),{activityId:state.activityId});
      requireFact(snap.unit?.courseId===state.courseId && snap.unit.classId===state.classId &&
        snap.unit.lessonKey===state.lessonKey && snap.activity?.id===state.activityId);
      return snap;
    }
    const submitted=snap=>["submitted","accepted"].includes(snap.submission?.state) && snap.submission.currentVersion.contentText===answer;
    const accepted=snap=>submitted(snap) && snap.submission.state==="accepted" && snap.completion.completed===true &&
      snap.feedback.filter(f=>f.status==="released" && f.origin==="teacher" && f.submissionVersionId===snap.submission.currentVersion.id && f.feedbackText===feedback && !f.requiresRevision).length===1;
    let unit=await readUnit();
    if(!unit.formative?.attempted){
      mark("select-formative-answer",p);await p.getByRole("radio").first().check();
      mark("submit-formative-answer",p);
      await latched(p,"/api/learning/activities/"+state.activityId+"/formative-attempt",()=>btn(p,"提交检查").click(),undefined,async()=>{
        const saved=await readUnit();return saved.formative?.attempted===true && saved.formative.attemptCount===1;
      });
    }
    if(!unit.submission || unit.submission.state==="draft"){
      const text=p.getByLabel("学习产物正文",{exact:true});
      await expect(text).toBeEnabled();
      mark("write-personal-answer",p);await text.fill(answer);
      await expect(btn(p,"封存并提交")).toBeEnabled({timeout:35000});
      mark("seal-personal-answer",p);await latched(p,"/api/learning/activities/"+state.activityId+"/submission/submit",()=>btn(p,"封存并提交").click(),undefined,async()=>submitted(await readUnit()));
    }
    unit=await readUnit();
    requireFact(submitted(unit) && unit.formative?.attempted && unit.formative.attemptCount===1);
    requireFact(!state.submissions[a]||state.submissions[a]===unit.submission.id);state.submissions[a]=unit.submission.id;save();
    step="individual-feedback-"+(i+1);
    if(unit.submission.state!=="accepted"){
      await t.goto("/teaching/submissions/"+state.submissions[a]);
      await expect(t.locator("main")).toContainText(answer,{timeout:30000});
      await t.getByLabel("教师确认反馈",{exact:true}).fill(feedback);
      for(const select of await t.locator("main select").all())await select.selectOption("met");
      await latched(t,"/api/teaching/submissions/"+state.submissions[a]+"/decision",()=>btn(t,"发布反馈并接受").click(),undefined,async()=>accepted(await readUnit()));
    }
    requireFact(accepted(await readUnit()));
    // New isolated browser without cookies, genuine sign-in, then refresh.
    const c=await context(i===1),fresh=await c.newPage();pageStudents.set(fresh,i+1);
    requireFact(await login(fresh,a,studentPassword(i),personal()));
    mark("read-released-feedback-after-login",fresh);await expect(fresh.getByText(feedback,{exact:true})).toBeVisible({timeout:35000});
    mark("reload-personal-feedback",fresh);await fresh.reload();
    await expect(fresh.getByText("教师已接受",{exact:true}).first()).toBeVisible();
    await expect(fresh.getByText(feedback,{exact:true})).toBeVisible();await timed(c.close(),8000);
    passed("personal-submission-feedback-relogin-"+(i+1));
  }
}
async function finish(t,student){
  step="end-and-read-back";
  if((await room(t)).session.status==="active"){
    await teaching(t,"现场课堂");await btn(t,"结束本节课堂").click();
    await latched(t,"/api/classroom/live",()=>btn(t,"确认结束本节").click(),b=>b.action==="end"&&b.sessionId===state.sessionId,async()=>{
      const saved=await room(student);return saved.session.id===state.sessionId && saved.session.status==="ended" && saved.group.stage==="done" && saved.group.conclusion===synthetic.conclusion;
    });
  }
  const v=await room(student);requireFact(v.session.status==="ended"&&v.group.stage==="done"&&v.group.conclusion===synthetic.conclusion);
  await health(t);
  passed("archived-test-class");
}
async function closeInterrupted(t){
  step="verify-interrupted-rehearsal";
  const db=await read(t,"/api/teaching/courses");
  const actor=db.receipt?.actorId;
  requireFact(db.receipt?.action==="list-courses" && typeof actor==="string" && actor.trim());
  const courses=db.courses.filter(c=>c.courseName===courseName);
  requireFact(courses.length===1 && sameActor(courses[0].ownerTeacherId,actor));
  state.courseId=courses[0].courseId;
  const classes=db.classes.filter(c=>c.courseId===state.courseId);
  requireFact(classes.length===1 && classes[0].className===className && sameActor(classes[0].ownerTeacherId,actor));
  state.classId=classes[0].classId;
  const members=db.memberships.filter(m=>m.courseId===state.courseId || m.classId===state.classId);
  const accounts=(await read(t,rosterPath())).accounts; // metadata only
  const matchingActors = run==="e2e46878171465" ? names.map((_,i)=>"pilot-"+run+"-"+(i+1)) : actors;
  mark("verify-exact-synthetic-roster-before-end",t);
  requireFact(accounts.length===2 && members.length===2 && matchingActors.every((id,i)=>
    accounts.filter(a=>a.account===id && a.displayName===names[i] && a.activated===true).length===1 &&
    members.filter(m=>m.studentId===id && m.membershipStatus==="approved" && m.courseId===state.courseId && m.classId===state.classId).length===1));
  const lessons=(await read(t,"/api/teaching/courses/"+state.courseId+"/lessons")).lessons;
  const choices=(await read(t,"/api/classroom/live",{...liveBase(),choices:"1"})).choices;
  requireFact(lessons.length===1 && lessons[0].title===baseLessonTitle && lessons[0].latestVersion===1 &&
    choices.length===1 && choices[0].lessonKey===lessons[0].lessonKey && choices[0].version===1 &&
    choices[0].questions.some(q=>q.id===question.id && q.prompt===question.prompt));
  const history=(await read(t,"/api/classroom/live",{...liveBase(),history:"1"})).sessions;
  requireFact(history.length===1 && history[0].id && history[0].activityId===choices[0].activityId);
  const sessionId=history[0].id;
  const verify=async()=>{
    const view=await read(t,"/api/classroom/live",{...liveBase(),sessionId});
    const s=view.session;
    requireFact(view.role==="teacher" && view.unassigned.length===0 && view.groups.length===1 && view.groups[0].members===2 &&
      s?.id===sessionId && s.courseId===state.courseId && s.classId===state.classId && s.lessonKey===choices[0].lessonKey &&
      s.activityId===choices[0].activityId && s.version===1 && s.lessonTitle===baseLessonTitle && s.questionId===question.id &&
      s.brief===question.prompt && ["active","ended"].includes(s.status));
    return s.status;
  };
  const before=await verify();
  passed("exact-owned-synthetic-class-roster-lesson-session");
  if(before==="active"){
    await teaching(t,"现场课堂");
    await expect(t.getByRole("combobox",{name:/^当前班级/})).toHaveValue(state.classId);
    await health(t);
    requireFact(await verify()==="active");
    step="close-interrupted";confirmedCloseSession=sessionId;
    try{
      await btn(t,"结束本节课堂").click();
      await latched(t,"/api/classroom/live",()=>btn(t,"确认结束本节").click(),
        b=>b.action==="end" && b.sessionId===sessionId && b.courseId===state.courseId && b.classId===state.classId,async()=>await verify()==="ended");
    }finally{confirmedCloseSession=undefined;}
  }
  requireFact(await verify()==="ended");
  await health(t);
  step="interrupted-rehearsal-ended";passed(before==="active"?"teacher-closed-interrupted-rehearsal":"already-ended-readback");
  receipt("ended");status("ENDED verified synthetic rehearsal "+run);
}
async function main(){
  openState();status("Run "+run+" ("+expected.slice(0,7)+")");
  browser=await chromium.launch({headless:true});
  const c=await context(),t=await c.newPage();
  step="canonical-version-health";await health(t);passed(step);
  step="teacher-authentication";await openTeacher(t);
  if(finishInterrupted){await closeInterrupted(t);return;}
  await provision(t);await provisionAccounts(t);
  step="two-student-first-login";const students=[];
  for(let i=0;i<2;i++) students.push(await enterStudent(t,i));
  diagnosticStudent=0;diagnosticPage=t;await health(t);await approveAndGroup(t,students);await enterLive(t,students);
  await collaborate(t,students);await individual(t,students);await finish(t,students[0]);
  receipt("passed");status("ACCEPTED teacher=1 syntheticStudents=2 group=1 sharedAiStages=3 personalFeedbackReadbacks=2");
}
progress();
main().catch(async error=>{
  process.exitCode=1;
  const page=diagnosticPage;
  const route=page&&!page.isClosed()?pagePath(page.url()):"none";
  if(state&&lock&&fs.existsSync(lock)&&fs.readFileSync(lock,"utf8")===String(process.pid))receipt("blocked:"+step);
  const form=await bounded(formType(page),3000,"unavailable");
  await bounded(authDiagnostics(page).catch(()=>{}),9000,undefined);
  const frame=String(error?.stack||"").split("\n").filter(line=>/^\s*at /.test(line)&&!line.includes("at requireFact ")).map(line=>line.match(/production-acceptance\.cjs:(\d+):\d+/)).find(Boolean);
  const line=frame?frame[1]:"unknown";
  status("BLOCKED phase="+step+" substep="+substep+" student="+diagnosticStudent+" path="+route+" form="+form+" line="+line+" lastHttp="+(lastHttp||"none")+" exchange="+lastExchange+" auth="+authExchange+" guard="+(lastUi||"none")+" reason="+(lastReason||"none")+" retryAfterSeconds="+(retryAfter??"none")+" run="+(/^[a-z0-9]{8,24}$/.test(run)?run:"invalid"));
}).finally(async()=>{
  pending.clear();
  if(browser && await bounded(browser.close().then(()=>true,()=>false),8000,false)!==true)stopHungRun("browser-cleanup");
  unlockOwnedRun();clearTimeout(watchdog);
  // A remote transport socket may remain live even after disposal returns.
  // The process has already synchronously written every receipt and status.
  process.exit(process.exitCode||0);
});
