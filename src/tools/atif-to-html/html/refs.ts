import { escapeHtml } from "./markdown.js";

export interface ChildQuoteRef {
  childId: string;
  label: string;
  quote: string;
  firstTimestamp: string;
}

export interface StepHtmlEntry {
  stepId: number;
  timestamp?: string;
  html: string;
}

interface HtmlToken {
  kind: "tag" | "text";
  raw: string;
  anchorDepth: number;
}

interface NormChar {
  ch: string;
  tokenIndex: number;
  rawStart: number;
  rawEnd: number;
}

interface IndexedStep {
  entry: StepHtmlEntry;
  tokens: HtmlToken[];
  normText: string;
  chars: NormChar[];
}

interface BadgeSpec {
  offset: number;
  html: string;
}

const HTML_TOKEN_RE = /<[^>]+>|[^<]+/g;
const OPEN_A_RE = /^<a(?:\s|>)/i;
const CLOSE_A_RE = /^<\/a\s*>/i;
const CLOSE_INLINE_RE = /^<\/(?:code|strong|em|del)\s*>/i;
const BLOCK_TAG_RE = /^<\/?(?:p|div|li|ul|ol|h[1-6]|tr|td|th|blockquote|pre|hr|br|table|thead|tbody|figure)\b/i;

const ENTITY_MAP: ReadonlyArray<readonly [string, string]> = [
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
];

/**
 * Match child session/branch quotes against rendered parent step HTML and insert
 * an inline pill `<a class="child-ref-link" id="ref-<childId>" href="#node-<childId>">`
 * immediately after each matched snippet without wrapping the prose or nesting links.
 */
export function linkChildQuotesInSteps(
  steps: StepHtmlEntry[],
  children: ChildQuoteRef[],
): { htmlByStepId: Map<number, string>; matchedChildIds: Set<string> } {
  const htmlByStepId = new Map<number, string>();
  const matchedChildIds = new Set<string>();
  for (const step of steps) htmlByStepId.set(step.stepId, step.html);
  if (steps.length === 0 || children.length === 0) return { htmlByStepId, matchedChildIds };

  const indexed = steps.map(indexStepHtml);
  const assignments = new Map<number, Array<{ child: ChildQuoteRef; start: number; end: number }>>();

  for (const child of children) {
    const needle = normalize(child.quote);
    if (!needle) continue;
    const candidates: Array<{ stepIndex: number; pos: number }> = [];
    for (let i = 0; i < indexed.length; i += 1) {
      const item = indexed[i];
      if (!item) continue;
      const pos = item.normText.indexOf(needle);
      if (pos !== -1) candidates.push({ stepIndex: i, pos });
    }
    if (candidates.length === 0) continue;
    const chosen = chooseStepCandidate(candidates, indexed, child.firstTimestamp);
    if (!chosen) continue;
    const list = assignments.get(chosen.stepIndex) ?? [];
    list.push({ child, start: chosen.pos, end: chosen.pos + needle.length });
    assignments.set(chosen.stepIndex, list);
    matchedChildIds.add(child.childId);
  }

  for (const [stepIndex, matches] of assignments.entries()) {
    const step = indexed[stepIndex];
    if (!step) continue;
    htmlByStepId.set(step.entry.stepId, insertPillsInStepHtml(step, matches));
  }

  return { htmlByStepId, matchedChildIds };
}

function chooseStepCandidate(
  candidates: Array<{ stepIndex: number; pos: number }>,
  indexed: IndexedStep[],
  childTimestamp: string,
): { stepIndex: number; pos: number } | undefined {
  if (candidates.length === 1 || !childTimestamp) return candidates[0];
  let bestBefore: { stepIndex: number; pos: number } | undefined;
  for (const candidate of candidates) {
    const stepTs = indexed[candidate.stepIndex]?.entry.timestamp;
    if (stepTs && compareTimestamps(stepTs, childTimestamp) <= 0) {
      bestBefore = candidate;
    }
  }
  return bestBefore ?? candidates[0];
}

function compareTimestamps(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
  return a.localeCompare(b);
}

function indexStepHtml(entry: StepHtmlEntry): IndexedStep {
  const tokens: HtmlToken[] = [];
  let anchorDepth = 0;
  for (const match of entry.html.matchAll(HTML_TOKEN_RE)) {
    const raw = match[0];
    if (raw.startsWith("<")) {
      if (OPEN_A_RE.test(raw)) anchorDepth += 1;
      tokens.push({ kind: "tag", raw, anchorDepth });
      if (CLOSE_A_RE.test(raw) && anchorDepth > 0) anchorDepth -= 1;
    } else {
      tokens.push({ kind: "text", raw, anchorDepth });
    }
  }

  const chars: NormChar[] = [];
  let lastWasSpace = true;

  const pushSpace = (tokenIndex: number, rawStart: number, rawEnd: number): void => {
    if (lastWasSpace) return;
    chars.push({ ch: " ", tokenIndex, rawStart, rawEnd });
    lastWasSpace = true;
  };

  for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex += 1) {
    const token = tokens[tokenIndex];
    if (!token) continue;
    if (token.kind === "tag") {
      if (BLOCK_TAG_RE.test(token.raw)) pushSpace(-1, 0, 0);
      continue;
    }
    const raw = token.raw;
    let i = 0;
    while (i < raw.length) {
      let decoded = raw[i] ?? "";
      let end = i + 1;
      if (decoded === "&") {
        for (const [entity, value] of ENTITY_MAP) {
          if (raw.startsWith(entity, i)) {
            decoded = value;
            end = i + entity.length;
            break;
          }
        }
      }
      if (/\s/.test(decoded)) {
        pushSpace(tokenIndex, i, end);
      } else {
        chars.push({ ch: decoded.toLowerCase(), tokenIndex, rawStart: i, rawEnd: end });
        lastWasSpace = false;
      }
      i = end;
    }
  }

  while (chars.length > 0 && chars[chars.length - 1]?.ch === " ") chars.pop();
  const normText = chars.map((c) => c.ch).join("");
  return { entry, tokens, normText, chars };
}

function insertPillsInStepHtml(
  step: IndexedStep,
  matches: Array<{ child: ChildQuoteRef; start: number; end: number }>,
): string {
  const ordered = [...matches].sort((a, b) => a.end - b.end || a.start - b.start);
  const badgesByToken = new Map<number, BadgeSpec[]>();

  for (const match of ordered) {
    const lastChar = findLastMappedChar(step.chars, match.start, match.end);
    if (!lastChar) continue;

    const badgeHtml = `<a class="child-ref-link" id="ref-${match.child.childId}" href="#node-${match.child.childId}">${escapeHtml(match.child.label)}</a>`;
    const endToken = step.tokens[lastChar.tokenIndex];

    if (endToken && endToken.anchorDepth === 0) {
      let targetIndex = lastChar.tokenIndex;
      let targetOffset = lastChar.rawEnd;
      if (targetOffset === endToken.raw.length) {
        while (targetIndex + 1 < step.tokens.length) {
          const nextTok = step.tokens[targetIndex + 1];
          if (nextTok && nextTok.kind === "tag" && CLOSE_INLINE_RE.test(nextTok.raw)) {
            targetIndex += 1;
            targetOffset = nextTok.raw.length;
          } else {
            break;
          }
        }
      }
      const badges = badgesByToken.get(targetIndex) ?? [];
      badges.push({ offset: targetOffset, html: badgeHtml });
      badgesByToken.set(targetIndex, badges);
    } else {
      const closeIndex = findClosingAnchorToken(step.tokens, lastChar.tokenIndex);
      const closeToken = step.tokens[closeIndex];
      if (closeToken) {
        const badges = badgesByToken.get(closeIndex) ?? [];
        badges.push({ offset: closeToken.raw.length, html: badgeHtml });
        badgesByToken.set(closeIndex, badges);
      }
    }
  }

  let out = "";
  for (let tokenIndex = 0; tokenIndex < step.tokens.length; tokenIndex += 1) {
    const token = step.tokens[tokenIndex];
    if (!token) continue;
    const badges = (badgesByToken.get(tokenIndex) ?? []).sort((a, b) => a.offset - b.offset);
    if (badges.length === 0) {
      out += token.raw;
      continue;
    }
    if (token.kind === "tag") {
      out += token.raw;
      for (const badge of badges) out += badge.html;
      continue;
    }
    let cursor = 0;
    for (const badge of badges) {
      if (badge.offset > cursor) {
        out += token.raw.slice(cursor, badge.offset);
        cursor = badge.offset;
      }
      out += badge.html;
    }
    if (cursor < token.raw.length) out += token.raw.slice(cursor);
  }
  return out;
}

function findLastMappedChar(chars: NormChar[], start: number, end: number): NormChar | undefined {
  for (let i = Math.min(end, chars.length) - 1; i >= start; i -= 1) {
    const c = chars[i];
    if (c && c.tokenIndex >= 0) return c;
  }
  return undefined;
}

function findClosingAnchorToken(tokens: HtmlToken[], startIndex: number): number {
  for (let i = startIndex + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token && token.kind === "tag" && CLOSE_A_RE.test(token.raw) && token.anchorDepth === 1) {
      return i;
    }
  }
  return startIndex;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}
