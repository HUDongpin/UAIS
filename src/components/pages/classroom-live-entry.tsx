"use client";

import Link from "next/link";
import { useAppPreferences } from "@/components/providers/app-preferences";
import { useSessionUser } from "@/components/providers/session-user";
import { liveClassHref, useClassroomLive } from "./use-classroom-live";

export function ClassroomLiveEntry({
  courseId,
  classId,
}: {
  courseId: string;
  classId: string;
}) {
  const { locale } = useAppPreferences();
  const user = useSessionUser();
  const { data } = useClassroomLive(
    { courseId, classId },
    locale,
    user?.role === "student",
    15000,
  );
  if (!data?.session) return null;
  const { session } = data;
  const zh = locale === "zh-CN";
  const active = session.status === "active";
  const groupId =
    data.groupsEnabled && data.groups.length === 1
      ? data.groups[0].id
      : undefined;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Link
        href={liveClassHref({
          courseId,
          classId,
          sessionId: session.id,
          groupId,
        })}
        className="inline-flex min-h-11 items-center rounded-full bg-[var(--accent)] px-5 py-2 font-semibold text-white"
      >
        {active
          ? zh
            ? "进入当前课堂"
            : "Enter current class"
          : zh
            ? "回看小组课堂"
            : "Review group class"}
      </Link>
      <span className="text-sm text-[var(--muted)]">{session.title}</span>
    </div>
  );
}
