export type LiveStage = "initial" | "revision" | "conclusion" | "done";
export type LiveHostStatus = "pending" | "running" | "ready" | "failed";
export type LiveRole = "teacher" | "student";

export type LiveChoice = {
  lessonKey: string;
  lessonTitle: string;
  activityId: string;
  version: number;
  title: string;
  brief: string;
  questions?: { id: string; prompt: string }[];
  questionId?: string;
};
export type LiveSession = LiveChoice & {
  id: string;
  courseId: string;
  classId: string;
  status: "active" | "ended";
};
export type LiveRosterGroup = { id: string; name: string; members: number };
export type LiveGroup = LiveRosterGroup & {
  stage: LiveStage;
  initial: string;
  revision: string;
  conclusion: string;
  help: boolean;
  paused: boolean;
  hostStatus: LiveHostStatus;
};
export type LiveMessage = {
  id: string;
  role: LiveRole | "assistant";
  author: string;
  text: string;
  createdAt: string;
};
export type LiveRoom = LiveGroup & { messages: LiveMessage[] };
export type LiveReading = {
  title: string;
  lessonTitle: string;
  brief: string;
  translation: string[];
};
export type LiveView = {
  reading?: LiveReading;
  session: LiveSession | null;
  groups: LiveGroup[];
  unassigned: { account: string; displayName: string }[];
  group: LiveRoom | null;
  groupsEnabled: boolean;
  rosterGroupCount: number;
  role: LiveRole;
};

export function initialLiveGroup(group: LiveRosterGroup): LiveGroup {
  return {
    id: group.id,
    name: group.name,
    members: group.members,
    stage: "initial",
    initial: "",
    revision: "",
    conclusion: "",
    help: false,
    paused: false,
    hostStatus: "pending",
  };
}
