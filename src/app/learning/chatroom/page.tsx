import { createLearningReturnPath } from "@/lib/auth/login-return-path";
import type { Metadata } from "next";
import { LearningChatroomPage } from "@/components/pages/learning-page-chatroom";
import type { Locale } from "@/i18n/copy";
import { getLocalizedRouteMetadata } from "@/lib/server/localized-route-metadata";

const metadataByLocale = {
  "zh-CN": {
    title: "人机协作聊天室 | 优爱思",
    description: "学生小组与 AI 智能体协作、导出和分享学习记录。",
  },
  "en-US": {
    title: "Human-AI Chatroom | UAIS",
    description:
      "Student group chat with AI agents, export, and share workflows.",
  },
} satisfies Record<Locale, Metadata>;

export function generateMetadata(): Promise<Metadata> {
  return getLocalizedRouteMetadata(metadataByLocale);
}

export default async function Page({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const query = (await searchParams) ?? {};
  const value = (key: string) =>
    typeof query[key] === "string" ? query[key] : undefined;
  return (
    <LearningChatroomPage
      returnHref={createLearningReturnPath({
        courseId: value("courseId"),
        classId: value("classId"),
        lessonKey: value("lessonKey"),
        activityId: value("activityId"),
      })}
    />
  );
}
