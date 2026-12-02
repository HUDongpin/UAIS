import type { Locale } from "@/i18n/copy";
import { completeChatroomAgentTurn, createLearningChatroomCompleterPool, type ChatroomAgentMessage } from "@/lib/server/learning-chatroom-agent-providers";
import { createLearningChatroomAgentSystemPrompt, wrapLearningChatroomUntrustedContent } from "@/lib/server/learning-chatroom-prompt-safety";
import type { LiveRoom, LiveSession } from "./domain";
import { chooseGuidedQuestion } from "./guided-question";

export function mathHostMessages(session: LiveSession, room: LiveRoom, locale: Locale): ChatroomAgentMessage[] {
  const steps = {
    initial: "Invite students to propose a first claim about a concrete part of this problem, with a reason. Invite a peer to test it.",
    revision: "Refer to one specific line in the group's initial claim. Ask one question that helps a peer test its reasoning, direction or a counterexample.",
    conclusion: "Compare the group's initial claim and revision. Ask them to check one outstanding condition and agree on their final argument.",
    done: "",
  };
  const prompt = [
    "You are the mathematics facilitator for one small group in a university class.",
    steps[room.stage],
    "Focus on the selected published question. Ask one short question for peers to discuss. Avoid revealing the missing proof step or a complete counterexample inside the question.",
    "If a claim might be false, ask students to test it; do not affirm it as true. Quote only words actually present in the group's work. Give neither a worked solution nor a grade.",
    locale === "en-US" ? "Write in English." : "使用简体中文。",
  ].join("\n");
  const context = {
    lesson: session.lessonTitle, task: session.title, publishedBrief: session.brief.slice(0, 16000),
    initialClaim: room.initial, revision: room.revision,
    recentDiscussion: room.messages.filter(m => m.role !== "assistant").slice(-8).map(m => m.text.slice(0, 800)),
  };
  return [
    { role: "system", content: createLearningChatroomAgentSystemPrompt({ personaPrompt: prompt, locale }) },
    { role: "user", content: wrapLearningChatroomUntrustedContent(JSON.stringify(context)) },
  ];
}

export async function generateMathPrompt(env: Record<string, string | undefined>, session: LiveSession, room: LiveRoom, locale: Locale) {
  const deadline = Date.now() + 16_000;
  const response = await completeChatroomAgentTurn({
    pool: createLearningChatroomCompleterPool({ env }), preferredRole: "text-reasoning",
    messages: mathHostMessages(session, room, locale), maxTokens: 320,
    remainingMs: () => deadline - Date.now(),
    resolveTimeoutMs: remaining => remaining >= 1000 ? Math.min(10_000, remaining) : undefined,
  });
  const text = response.content.trim();
  if (!text || text.length > 4000) throw new Error("classroom-host-invalid-response");
  return chooseGuidedQuestion(session, room, locale, text);
}
