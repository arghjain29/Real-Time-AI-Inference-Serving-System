const NEGATIONS = new Set(["not", "no", "never", "without", "cannot"]);

const OPPOSITES = [
  ["enable", "disable"],
  ["on", "off"],
  ["open", "close"],
  ["start", "stop"],
  ["add", "remove"],
  ["create", "delete"],
  ["increase", "decrease"],
  ["upgrade", "downgrade"],
  ["upload", "download"],
  ["import", "export"],
  ["install", "uninstall"],
  ["gain", "lose"],
  ["buy", "sell"],
  ["before", "after"],
  ["ascending", "descending"],
  ["minimum", "maximum"],
  ["high", "low"],
  ["best", "worst"],
];

/** Words that can change without changing what is being asked. */
const FILLER = new Set(
  "a an the is are was were be do does did i me my you your we can could should would how what which please tell give of to in for it that this".split(
    " ",
  ),
);

const toWords = (prompt) =>
  prompt
    .toLowerCase()
    .replace(/n['’]t\b/g, " not")
    .match(/[\p{L}\p{N}+#]+/gu) ?? [];

const toNumbers = (prompt) =>
  (prompt.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replaceAll(",", ""));

const sameItems = (a, b) =>
  a.length === b.length && a.toSorted().join(" ") === b.toSorted().join(" ");

const missingFrom = (words, other) =>
  [...new Set(words)].filter((word) => !other.includes(word));

function hasOpposites(a, b) {
  return OPPOSITES.some(
    ([x, y]) =>
      (a.includes(x) && !a.includes(y) && b.includes(y) && !b.includes(x)) ||
      (a.includes(y) && !a.includes(x) && b.includes(x) && !b.includes(y)),
  );
}

function hasOneWordSwapped(a, b) {
  const contentA = a.filter((word) => !FILLER.has(word));
  const contentB = b.filter((word) => !FILLER.has(word));
  return (
    missingFrom(contentA, contentB).length === 1 &&
    missingFrom(contentB, contentA).length === 1
  );
}

/**
 * Finds differences that embeddings mostly ignore but that change the answer.
 * Returns the reason two prompts must not share an answer, or null.
 */
export function findConflict(promptA, promptB) {
  if (!sameItems(toNumbers(promptA), toNumbers(promptB))) return "numbers";

  const a = toWords(promptA);
  const b = toWords(promptB);
  if (
    a.some((word) => NEGATIONS.has(word)) !==
    b.some((word) => NEGATIONS.has(word))
  )
    return "negation";
  if (hasOpposites(a, b)) return "opposites";
  if (sameItems(a, b) && a.join(" ") !== b.join(" ")) return "word order";
  if (hasOneWordSwapped(a, b)) return "one word swapped";
  return null;
}
