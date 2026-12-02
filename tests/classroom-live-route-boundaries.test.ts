// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createLiveHandler } from "@/lib/classroom-live/handler";
import { createUaisAppSessionCookie } from "@/lib/server/uais-app-session";

const url = "https://classroom.test/api/classroom/live";
const env = { UAIS_APP_SESSION_SIGNING_SECRET: "synthetic-classroom-secret-that-is-only-used-for-tests",
  UAIS_TEACHER_AUTH_SESSION_SIGNING_SECRET: "synthetic-separate-teacher-cookie-signing-secret" };
function post(body: Record<string,unknown>, origin: string, cookie = "") {
  return new Request(url, { method: "POST", headers: { origin, cookie, "content-type": "application/json", "idempotency-key": "local-test" },
    body: JSON.stringify({ courseId: "math", classId: "section-a", ...body }) });
}

describe("live classroom route access", () => {
  it("rejects a cross-site submission before touching sessions or group work", async () => {
    const authorize = vi.fn(), store = vi.fn();
    const res = await createLiveHandler({env,authorize,store})(post({action:"message",text:"test"}, "https://other.test"));
    expect(res.status).toBe(403);
    expect(authorize).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
  });
  it("requires the authenticated teacher's second session before starting or ending class", async () => {
    const store = vi.fn();
    const user = {account:"t",role:"teacher" as const,displayName:"Teacher",department:"Math"};
    const cookie = createUaisAppSessionCookie(user, { secret:env.UAIS_APP_SESSION_SIGNING_SECRET });
    const handler = createLiveHandler({ env, store });
    expect((await handler(post({action:"start"}, "https://classroom.test",cookie))).status).toBe(403);
    expect((await handler(post({action:"end"}, "https://classroom.test"))).status).toBe(401);
    expect(store).not.toHaveBeenCalled();
  });
  it("a group activity cannot become a private AI request when groups are switched off", async () => {
    const authorize = async () => ({role:"student" as const,account:"a",displayName:"A",groups:[{id:"g",name:"Group",members:1,accounts:["a"]}],unassigned:[]});
    const host = vi.fn();
    const handler = createLiveHandler({env, authorize, host, store:vi.fn()});
    const res = await handler(post({action:"host",groupId:"g",stage:"initial"}, "https://classroom.test"));
    expect(res.status).toBe(403);
    expect(host).not.toHaveBeenCalled();
  });
});
