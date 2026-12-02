// Used on the server after a provider turn. The original lesson packages also
// contain private answer guides; only these two published question strings are consulted.
import naturalNumbers from "../../../data/classroom-lessons/01-natural-numbers.json";
import induction from "../../../data/classroom-lessons/02-induction.json";
import type { Locale } from "@/i18n/copy";
import type { LiveRoom, LiveSession } from "./domain";

const cyclePrompt = naturalNumbers.studentContent.questions.find(
  (q) => q.id === "cycle-model",
)?.prompt;
const inductionPrompt = induction.studentContent.questions.find(
  (q) => q.id === "proof-direction",
)?.prompt;

type Bilingual = readonly [zh: string, en: string];
type Stage = "initial" | "revision" | "conclusion";
type Move = { signal?: RegExp } & Record<Stage, Bilingual>;

// Each move elicits a check. In particular, neither the existence of a
// collision in T nor the validity of a student's candidate predicate is assumed.
const cycleMoves: Move[] = [
  {
    signal:
      /单射|一一|相同(?:的)?输出|不同(?:的)?输入|原像|逆像|injectiv|one.to.one|same (?:output|image)|preimages?|different inputs/i,
    initial: [
      "把 T 的三行输入和输出列成表，你们会怎样检查不同输入是否给出相同输出？",
      "How would you use a three-row input–output table for T to check whether different inputs ever share an output?",
    ],
    revision: [
      "请组员用 T 的全部三行配对检查这句话：表中能否找到两个不同输入对应同一输出？",
      "How does comparing the outputs in all three rows of T’s table test this claim?",
    ],
    conclusion: [
      "把每个输入及其输出列全以后，这张表怎样帮助你们判断 T 是否为单射？",
      "Once all three input–output pairs are listed, how does the table help you decide whether T is injective?",
    ],
  },
  {
    signal:
      /最大|终点|循环|回到|重复|无穷|无限|无尽|maximum|greatest|endless|loop|orbit|revisit|repeat|unending/i,
    initial: [
      "从 0 出发沿 T 连走六步，你们会怎样记录总步数和到过的不同符号数？",
      "Starting at 0, how would you record both the number of steps and the number of distinct symbols visited in six steps under T?",
    ],
    revision: [
      "沿 T 继续走时，怎样用一张记录表检验这句话是否把步数和不同符号数混在了一起？",
      "How could a table of successive steps under T test whether this claim distinguishes the step count from the number of distinct symbols visited?",
    ],
    conclusion: [
      "你们的最终解释会怎样用一段具体的行走记录区分“还能走一步”和“总能找到更大的自然数”？",
      "What sequence of steps would help your group explain the difference between being able to take another step and being able to find a greater natural number?",
    ],
  },
  {
    signal:
      /前驱|起点|输出.{0,3}0|指向.{0,2}0|T\(2\)\s*=\s*0|predecessor|starting element|points? to zero/i,
    initial: [
      "给 0、1、2 各画一支表示 T 的箭头，你们会拿哪支箭头和本课关于起点 0 的条件对照？",
      "After drawing one T-arrow from each of 0, 1 and 2, which arrow would you compare with the lesson’s condition on the starting element 0?",
    ],
    revision: [
      "请另一位组员从原题抄下 T 的三支箭头，哪支箭头可以帮助检验 0 能否成为某个符号的后继？",
      "If a teammate copies the three T-arrows exactly as given, which arrow helps test whether 0 can be the successor of a symbol?",
    ],
    conclusion: [
      "在最终理由中，你们会怎样用原题的一支箭头核对自然数后继的一条必要条件？",
      "How would you use one of the given arrows to check a necessary condition for the natural-number successor in your final argument?",
    ],
  },
];

const inductionMoves: Move[] = [
  {
    signal:
      /反例|命题举例|候选命题|谓词|counterexample|counter.example|predicate|countermodel/i,
    initial: [
      "先把题中 k=0 的代数论证写成一支箭头，箭尾和箭头分别是哪一个命题？",
      "If you draw a single arrow for the given algebraic argument at k=0, which proposition belongs at each end?",
    ],
    revision: [
      "如果提出一个候选反例命题，你们会怎样逐项检查它是否满足题中的两个前提？",
      "For a proposed counterexample predicate, how would you test each of the two premises in the given argument?",
    ],
    conclusion: [
      "你们会怎样检验候选命题既满足两个前提，又能在某个 n 处使全称结论失败？",
      "How would you verify that a proposed predicate satisfies both premises while the universal conclusion fails at some n?",
    ],
  },
  {
    signal:
      /任意|每(?:个|一)个?k|所有的?k|全称|量词|all k|every k|arbitrary|universal|quantifier/i,
    initial: [
      "把题中的“对任意 k”先用在 k=0 这一行，你们从哪个假设出发？",
      "Specialize the given argument to k=0: which proposition does it start by assuming?",
    ],
    revision: [
      "核对候选命题时，你们会怎样检查题中整条蕴含对每个 k 都成立？",
      "When testing a candidate predicate, how would you check the entire stated implication for every k?",
    ],
    conclusion: [
      "怎样让读者逐项核对 P(0)、对每个 k 的蕴含，以及你们对全称结论的判断？",
      "How would you let a reader check P(0), the implication for every k, and your judgment about the universal conclusion separately?",
    ],
  },
  {
    signal:
      /方向|箭头|假设|倒推|蕴含|direction|arrow|assum|backward|hypothesis|implication/i,
    initial: [
      "请把题中 k=0 的那一步画成箭头：哪端是假设，哪端是由它推出的命题？",
      "Draw the step in the given argument for k=0: which end is the assumption and which is the proposition derived from it?",
    ],
    revision: [
      "把题中的箭头放在已知的 P(0) 旁边看，你们要怎样检验能否用它推出 P(1)？",
      "Place the argument’s arrow beside the known P(0): how would you check whether that arrow can be used to obtain P(1)?",
    ],
    conclusion: [
      "你们怎样用两支标明假设和结论的箭头，解释题中论证与所需归纳步骤的关系？",
      "How would two arrows, each labeled with its assumption and conclusion, explain the relationship between the given argument and the induction step that is needed?",
    ],
  },
];

const generalMoves: Move[] = [
  {
    signal:
      /例子|举例|反例|举证|边界|检验|测试|图表|画图|example|instance|counter|boundar|test|diagram|table/i,
    initial: [
      "你们会选哪个具体例子来检验对这道题的第一种解释？",
      "What specific example would you use to test your group’s first interpretation of the question?",
    ],
    revision: [
      "另一位组员会用哪个例子检验这条理由是否成立？",
      "What example would a different member use to test this reasoning?",
    ],
    conclusion: [
      "你们的结论能解释所选例子的哪些细节？",
      "Which details of your example can your group’s conclusion explain?",
    ],
  },
  {
    initial: [
      "组里哪位同学愿意用题目中的一个条件提出第一种解释？",
      "What first explanation could a group member propose using one condition in the question?",
    ],
    revision: [
      "请另一位组员指出，题目中的哪个条件最能帮助你们检验这条理由？",
      "Which condition in the question would a second group member use to check this reasoning?",
    ],
    conclusion: [
      "你们会在最终结论中保留哪条理由，让同伴可以独立检查？",
      "Which reason will your group keep in its final conclusion so another group can check it independently?",
    ],
  },
];

function selectMove(moves: Move[], generated: string, evidence: string) {
  // If the group names a specific concept, keep the next turn on that topic.
  // The model selects between pertinent moves or suggests a direction when
  // the group's wording has not yet identified one.
  const pertinent = moves.filter(move => move.signal?.test(evidence));
  const candidates = pertinent.length ? pertinent : moves;
  return candidates.find(move => move.signal?.test(generated)) ?? pertinent[0] ?? moves[moves.length - 1];
}

function excerpt(text: string, locale: Locale): string {
  // Choose a contiguous piece of the student's text. Splitting at markup avoids
  // joining words from opposite sides of a tag and presenting them as a quote.
  const plain = text
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "\n")
    .replace(/<!--[\s\S]*?-->/g, "\n")
    .replace(/<\/?[a-z][\w:.-]*(?:\s[^<>]*)?\s*\/?>/gi, "\n")
    .replace(/https?:\/\/[^\s]+/gi, "\n");
  const parts = plain.split(/[\p{Cc}\p{Cf}“”「」『』"？?`]+/u).map((part) =>
    part
      .trim()
      .replace(/[。.]+$/u, "")
      .trimEnd(),
  );
  const part = parts.find((piece) => /[\p{L}\p{N}]/u.test(piece));
  if (!part) return "";
  const chars = Array.from(part);
  const limit = locale === "zh-CN" ? 38 : 72;
  if (chars.length <= limit) return part;
  let prefix = chars.slice(0, limit).join("");
  // When the length cap cuts into a later clause, prefer the complete thought.
  const clause = prefix.match(/^(.{8,})(?:[。；，,;]|\.\s)/u)?.[1];
  if (clause) return clause.trimEnd();
  if (locale === "en-US" && /\S/u.test(chars[limit]) && prefix.includes(" ")) {
    prefix = prefix.slice(0, prefix.lastIndexOf(" "));
  }
  return prefix
    .trimEnd()
    .replace(/[。.]+$/u, "")
    .trimEnd();
}

export function chooseGuidedQuestion(
  session: LiveSession,
  room: LiveRoom,
  locale: Locale,
  generated: string,
): string {
  const isCycle =
    session.questionId === "cycle-model" && session.brief === cyclePrompt;
  const isInduction =
    session.questionId === "proof-direction" &&
    session.brief === inductionPrompt;
  const moves = isCycle
    ? cycleMoves
    : isInduction
      ? inductionMoves
      : generalMoves;
  const stage: Stage = room.stage === "done" ? "conclusion" : room.stage;
  const prior =
    room.stage === "done"
      ? [room.conclusion, room.revision, room.initial]
      : stage === "conclusion"
        ? [room.revision, room.initial]
        : [room.initial];
  const recent = room.messages
    .filter((message) => message.role === "student")
    .slice(-6)
    .reverse()
    .map((message) => message.text);
  const work = [...prior, ...recent]
    .map((item) => excerpt(item, locale))
    .filter(Boolean);
  const question = selectMove(moves, generated, stage === "initial" ? "" : work[0] ?? "")[stage][
    locale === "zh-CN" ? 0 : 1
  ];
  if (stage !== "initial" && work[0]) {
    return locale === "zh-CN"
      ? "你们写到「" + work[0] + "」。" + question
      : "Your group wrote “" + work[0] + "”. " + question;
  }
  if (stage === "initial" && moves === generalMoves) {
    const prompt = excerpt(session.brief, locale);
    if (prompt)
      return locale === "zh-CN"
        ? "题面写到「" + prompt + "」。" + question
        : "The prompt says “" + prompt + "”. " + question;
  }
  return question;
}
