import type { Metadata } from "next";
import { TeachingPage } from "@/components/pages/teaching-page";
import type { Locale } from "@/i18n/copy";
import { getLocalizedRouteMetadata } from "@/lib/server/localized-route-metadata";

const metadataByLocale = {
  "zh-CN": {
    title: "我的教学 | 优爱思",
    description: "教师课程、班级、内容、智能体和数据管理工作台。",
  },
  "en-US": {
    title: "My Teaching | UAIS",
    description:
      "Teacher workspace for courses, classes, content, AI agents, and data.",
  },
} satisfies Record<Locale, Metadata>;

export function generateMetadata(): Promise<Metadata> {
  return getLocalizedRouteMetadata(metadataByLocale);
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const entry = {
    courseId: typeof query.courseId === "string" ? query.courseId : undefined,
    classId: typeof query.classId === "string" ? query.classId : undefined,
    sessionId:
      typeof query.sessionId === "string" ? query.sessionId : undefined,
  };
  if (!entry.courseId || !entry.classId) return <TeachingPage />;
  return <TeachingPage key={JSON.stringify(entry)} entry={entry} />;
}
