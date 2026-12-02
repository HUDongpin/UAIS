import type { UaisAppSessionUser } from "@/lib/auth/uais-app-session";
import { getUaisAppSessionUserFromCookieString } from "@/lib/server/uais-app-session";
import { authorizeLearningLoopTeacherCourse } from "@/lib/server/learning-loop-access";
import { isSameTeachingActorId } from "@/lib/server/teaching-actor-id";
import { createUaisTeachingCourseManagementRepository } from "@/lib/server/teaching-course-management-external-store";
import {
  assertTeachingCourseManagementLocalJsonRuntimeAllowed,
  readTeachingCourseManagementSnapshot,
  resolveTeachingCourseManagementDataDir,
} from "@/lib/server/teaching-course-management-store";
import type { TeachingCourseManagementDatabase } from "@/lib/server/teaching-course-management-types";
import { ClassroomLessonError } from "@/lib/classroom-lessons/domain";
import type { LiveRole, LiveRosterGroup } from "./domain";

// Server-only participation snapshot; never copy the account list into a public group.
export type LiveRosterSnapshot = LiveRosterGroup & { accounts: string[] };

export type LiveAccess = {
  role: LiveRole;
  account: string;
  displayName: string;
  groups: LiveRosterSnapshot[];
  unassigned: { account: string; displayName: string }[];
};

export function liveRoster(
  db: TeachingCourseManagementDatabase,
  courseId: string,
  classId: string,
  user: UaisAppSessionUser,
): LiveAccess {
  const classroom = db.classes.find(
    (item) => item.courseId === courseId && item.classId === classId,
  );
  const course = db.courses.find((item) => item.courseId === courseId);
  if (
    !classroom ||
    !course ||
    user.role === "admin" ||
    (user.role === "teacher" &&
      (!isSameTeachingActorId(course.ownerTeacherId, user.account) ||
        !isSameTeachingActorId(classroom.ownerTeacherId, user.account)))
  ) {
    throw new ClassroomLessonError(403, "classroom-access-denied");
  }
  const courseRoster = db.memberships.filter(
    (item) =>
      item.courseId === courseId && item.membershipStatus === "approved",
  );
  const roster = courseRoster.filter((item) => item.classId === classId);
  const approved = new Set(roster.map((item) => item.studentId));
  if (user.role === "student" && !approved.has(user.account))
    throw new ClassroomLessonError(403, "student-course-membership-required");
  const assigned = new Set<string>();
  const groups: LiveRosterSnapshot[] = [];
  for (const group of db.learningGroups ?? []) {
    if (group.courseId !== courseId) continue;
    // Older course-wide groups can belong to this classroom only when every
    // member's current enrolment identifies this class unambiguously.
    if (
      group.classId
        ? group.classId !== classId
        : !group.members.length ||
          group.members.some(
            (member) =>
              !approved.has(member.studentId) ||
              courseRoster.some(
                (item) =>
                  item.studentId === member.studentId &&
                  item.classId !== classId,
              ),
          )
    )
      continue;
    const members = group.members.filter((member) =>
      approved.has(member.studentId),
    );
    for (const member of members) assigned.add(member.studentId);
    if (
      user.role === "teacher" ||
      members.some((member) => member.studentId === user.account)
    )
      groups.push({
        id: group.groupId,
        name: group.groupName,
        members: members.length,
        accounts: members.map((m) => m.studentId),
      });
  }
  return {
    role: user.role,
    account: user.account,
    displayName: user.displayName,
    groups,
    unassigned:
      user.role === "teacher"
        ? roster
            .filter((item) => !assigned.has(item.studentId))
            .map((item) => ({
              account: item.studentId,
              displayName: item.studentDisplayName,
            }))
        : [],
  };
}

export async function authorizeLive(
  request: Request,
  env: Record<string, string | undefined>,
  courseId: string,
  classId: string,
) {
  const user = getUaisAppSessionUserFromCookieString(
    request.headers.get("cookie"),
    { env },
  );
  if (!user) throw new ClassroomLessonError(401, "classroom-session-required");
  if (user.role === "admin")
    throw new ClassroomLessonError(403, "classroom-access-denied");
  let roster: LiveAccess | undefined;
  async function load() {
    const repository = createUaisTeachingCourseManagementRepository({ env });
    if (!repository) assertTeachingCourseManagementLocalJsonRuntimeAllowed(env);
    const { database } = await readTeachingCourseManagementSnapshot({
      courseId,
      repository,
      dataDir: resolveTeachingCourseManagementDataDir(
        env.UAIS_TEACHING_COURSES_DATA_DIR,
      ),
    });
    return liveRoster(database, courseId, classId, user!);
  }
  if (user.role === "student") return load();
  const decision = await authorizeLearningLoopTeacherCourse({
    request,
    env,
    courseId,
    readCourseScope: async () => {
      roster = await load();
      return {
        course: { externalId: courseId, title: "" },
        classes: [{ externalId: classId, name: "" }],
      };
    },
  });
  if (decision.status !== "authorized" || !roster)
    throw new ClassroomLessonError(403, "teacher-classroom-access-required");
  return roster as LiveAccess;
}
