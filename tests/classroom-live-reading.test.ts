import { expect, it } from "vitest";
import induction from "../data/classroom-lessons/02-induction.json";
import { classroomLiveReading } from "@/lib/server/classroom-live-reading";

it("shows only the active language of a recognized question while keeping both original texts available", () => {
  const lessonTitle = induction.studentContent.title;
  const brief = induction.studentContent.questions.find(
    (question) => question.id === "proof-direction",
  )!.prompt;
  const [chinese, english] = brief.split(" / ");
  const session = { title: "本课任务", lessonTitle, brief };
  expect(classroomLiveReading(session, "zh-CN")).toEqual({
    title: "本课任务",
    lessonTitle: lessonTitle.split(" / ")[0],
    brief: chinese,
    translation: [lessonTitle.split(" / ")[1], english],
  });
  expect(classroomLiveReading(session, "en-US")?.brief).toBe(english);
  expect(session.brief).toBe(brief);
});

it("preserves division, mixed-language author instructions and edited example questions verbatim", () => {
  const title = "计算 x / y 和 x / (y + 1)";
  const custom = "讨论两条路线 / Explain only the second route.";
  const edited = induction.studentContent.questions[0].prompt + " 请另附图。";
  expect(
    classroomLiveReading(
      { title, lessonTitle: custom, brief: edited },
      "en-US",
    ),
  ).toBeUndefined();
  const brief = custom + "\n\n" + induction.studentContent.questions[0].prompt;
  const result = classroomLiveReading(
    { title, lessonTitle: custom, brief },
    "en-US",
  );
  expect(result?.title).toBe(title);
  expect(result?.lessonTitle).toBe(custom);
  expect(result?.brief).toBe(
    custom +
      "\n\n" +
      induction.studentContent.questions[0].prompt.split(" / ")[1],
  );
});
