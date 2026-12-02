"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveView } from "@/lib/classroom-live/domain";
import type { Locale } from "@/i18n/copy";

export type ClassroomScope = {
  courseId: string;
  classId: string;
  sessionId?: string;
  groupId?: string;
};

function queryFor({ courseId, classId, sessionId, groupId }: ClassroomScope) {
  const query = new URLSearchParams({ courseId, classId });
  if (sessionId) query.set("sessionId", sessionId);
  if (groupId) query.set("groupId", groupId);
  return query;
}

export function liveClassHref(scope: ClassroomScope) {
  return "/learning/classroom?" + queryFor(scope);
}

export function liveReadUrl(scope: ClassroomScope, locale: Locale) {
  const query = queryFor(scope);
  query.set("lang", locale);
  return "/api/classroom/live?" + query;
}

export function useClassroomLive(
  scope: ClassroomScope,
  locale: Locale,
  enabled = true,
  period = 4000,
) {
  const url =
    enabled && scope.courseId && scope.classId
      ? liveReadUrl(scope, locale)
      : "";
  const [result, setResult] = useState<{
    url: string;
    data?: LiveView;
    status?: number;
    updatedAt?: number;
  }>();
  const requestRefresh = useRef<() => Promise<void>>(async () => {});
  const refresh = useCallback(() => requestRefresh.current(), []);

  useEffect(() => {
    if (!url) return;
    let disposed = false;
    let ongoing: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw response.status;
        const data: LiveView = await response.json();
        if (
          !data ||
          !["student", "teacher"].includes(data.role) ||
          !Array.isArray(data.groups) ||
          !Array.isArray(data.unassigned) ||
          typeof data.groupsEnabled !== "boolean" ||
          !("session" in data) ||
          !("group" in data)
        ) {
          throw 503;
        }
        if (!disposed) setResult({ url, data, updatedAt: Date.now() });
      } catch (error) {
        if (!disposed) {
          const status = typeof error === "number" ? error : 503;
          setResult((prior) => ({
            url,
            data: prior?.url === url && status >= 500 ? prior.data : undefined,
            status,
            updatedAt:
              prior?.url === url && status >= 500 ? prior.updatedAt : undefined,
          }));
        }
      }
    }
    function read(force = false): Promise<void> {
      if (disposed || (!force && document.hidden)) return Promise.resolve();
      if (ongoing) return ongoing;
      clearTimeout(timer);
      ongoing = load().finally(() => {
        ongoing = undefined;
        if (!disposed) timer = setTimeout(() => void read(), period);
      });
      return ongoing;
    }
    const wake = () => void read();
    requestRefresh.current = async () => {
      if (ongoing) await ongoing;
      await read(true);
    };
    wake();
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timer);
      requestRefresh.current = async () => {};
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    };
  }, [period, url]);
  return {
    data: result?.url === url ? result.data : undefined,
    status: result?.url === url ? result.status : undefined,
    updatedAt: result?.url === url ? result.updatedAt : undefined,
    refresh,
  };
}
