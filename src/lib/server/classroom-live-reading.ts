import naturalNumbers from "../../../data/classroom-lessons/01-natural-numbers.json";
import induction from "../../../data/classroom-lessons/02-induction.json";
import type { Locale } from "@/i18n/copy";
import type { LiveReading, LiveSession } from "@/lib/classroom-live/domain";

// Only registered student-facing strings can be folded. A slash in an
// instructor's own instructions or in a division expression is ordinary text.
const translations = new Map<string, Record<Locale, string>>();
for (const { studentContent } of [naturalNumbers, induction]) {
  for (const original of [
    studentContent.title,
    ...studentContent.questions.map((question) => question.prompt),
  ]) {
    const parts = original.split(" / ");
    if (parts.length === 2 && parts.every((part) => part.trim())) {
      translations.set(original, { "zh-CN": parts[0], "en-US": parts[1] });
    }
  }
}

export function classroomLiveReading(
  session: Pick<LiveSession, "title" | "lessonTitle" | "brief">,
  locale: Locale,
): LiveReading | undefined {
  const other = locale === "zh-CN" ? "en-US" : "zh-CN";
  const translation: string[] = [];
  function localize(text: string) {
    return text
      .split("\n\n")
      .map((paragraph) => {
        const pair = translations.get(paragraph);
        if (!pair) return paragraph;
        translation.push(pair[other]);
        return pair[locale];
      })
      .join("\n\n");
  }
  const title = localize(session.title);
  const lessonTitle = localize(session.lessonTitle);
  const brief = localize(session.brief);
  return translation.length
    ? { title, lessonTitle, brief, translation }
    : undefined;
}
