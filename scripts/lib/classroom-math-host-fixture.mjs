import { createServer } from "node:http";

// The browser rehearsal exercises the provider adapter without sending student
// content off the test machine. Its responses are deliberately labelled.
export async function startClassroomMathHostFixture() {
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { messages } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const data = JSON.parse(messages[1].content.split("\n").slice(1, -1).join("\n"));
      if (data.initialClaim.includes("模拟主持服务不可用")) {
        response.writeHead(503).end();
        return;
      }
      const line = data.revision || data.initialClaim;
      const content = line ? `演练主持：你们写下了“${line.slice(0, 80)}”。哪一步可以验证这个理由？`
        : "演练主持：请一位同学说出初步判断，再请同伴说明理由。";
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content } }] }));
    } catch {
      response.writeHead(400).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
