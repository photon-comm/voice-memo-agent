const CODE_BLOCK = /```[\s\S]*?```/g;
const INLINE_CODE = /`([^`]*)`/g;
const MARKDOWN_LINK = /\[([^\]]*)\]\([^)]*\)/g;
const URL = /\bhttps?:\/\/\S+/gi;
const HEADING = /^\s{0,3}#{1,6}\s+/gm;
const BULLET = /^\s*(?:[-*+•]|\d+[.)])\s+/gm;
const EMPHASIS = /(\*\*|__|\*|_|~~)(?=\S)([\s\S]*?\S)\1/g;
const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/gu;
const CONTROL = /[\p{Cc}\p{Cf}]/gu;
const SENTENCE_END = /[.!?…](?=["')\]”’»」』]*(?:\s|$))|[。！？]["'”’」』]*/g;

/** Turns a model's reply into plain text that reads well aloud. */
export function toSpeakable(text: string): string {
  return text
    .replace(CODE_BLOCK, " ")
    .replace(MARKDOWN_LINK, "$1")
    .replace(URL, " ")
    .replace(INLINE_CODE, "$1")
    .replace(HEADING, "")
    .replace(BULLET, "")
    .replace(EMPHASIS, "$2")
    .replace(EMOJI, "")
    .replace(/\r?\n+/g, " ")
    .replace(CONTROL, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function weight(char: string): number {
  return WIDE.test(char) ? 3 : char.length;
}

/**
 * The length of text as it is spoken: a Chinese, Japanese or Korean
 * character counts as three, since it takes about as long to say as three
 * Latin letters.
 */
export function speechLength(text: string): number {
  let length = 0;
  for (const char of text) {
    length += weight(char);
  }
  return length;
}

/** The index at which the speech length of text would pass budget. */
function indexWithin(text: string, budget: number): number {
  let used = 0;
  let index = 0;
  for (const char of text) {
    used += weight(char);
    if (used > budget) {
      break;
    }
    index += char.length;
  }
  return index;
}

/**
 * Cuts text to a speech length of at most maxChars, at the end of a sentence
 * when one ends in the second half of the limit, else at a word break, so
 * the voice message never stops mid-word.
 */
export function capLength(text: string, maxChars: number): string {
  if (speechLength(text) <= maxChars) {
    return text;
  }
  const end = indexWithin(text, maxChars);
  let cut = -1;
  for (const match of text.slice(0, end).matchAll(SENTENCE_END)) {
    cut = match.index + match[0].length;
  }
  if (cut >= end / 2) {
    return text.slice(0, cut).trim();
  }
  const room = text.slice(0, indexWithin(text, maxChars - 1));
  const space = room.lastIndexOf(" ");
  const trimmed = (space >= end / 2 ? room.slice(0, space) : room).replace(/[\s,;:，、–—-]+$/, "");
  return `${trimmed}…`;
}

/** Limits untrusted inbound text before it reaches the model. */
export function clampInbound(text: string, maxChars: number): string {
  const clean = text
    .replace(CONTROL, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean;
}
