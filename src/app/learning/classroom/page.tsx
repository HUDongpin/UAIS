import { ClassroomLivePage } from "@/components/pages/classroom-live-page";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const value = (key: string) =>
    typeof query[key] === "string" ? query[key] : undefined;
  const scope = {
    courseId: value("courseId") ?? "",
    classId: value("classId") ?? "",
    sessionId: value("sessionId"),
    groupId: value("groupId"),
  };
  return <ClassroomLivePage key={JSON.stringify(scope)} scope={scope} />;
}
