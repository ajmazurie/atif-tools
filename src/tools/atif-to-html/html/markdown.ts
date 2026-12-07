const CURSOR_CONTENT_AT_START_RE = /^<cursor-content\b([^>]*)>(?:<\/cursor-content>)?/i;
const VISUALIZATION_KIND_RE = /\bkind="visualization"/i;
const VISUALIZATION_SRC_RE = /\bsrc="([^"]+)"/i;
const ALLOWED_SCHEMES = new Set(["http:", "https:", "mailto:", "cursor:"]);
const RELATIVE_URL_BASE = "https://atif.invalid/base/";
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const HR_RE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const BLOCKQUOTE_RE = /^ {0,3}> ?/;
const UL_ITEM_RE = /^( *)([-*+])[ \t]+(.*)$/;
const OL_ITEM_RE = /^( *)(\d+)\.[ \t]+(.*)$/;
const TABLE_SEP_RE = /^\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?$|^\|[ \t]*:?-{3,}:?[ \t]*\|$/;

export interface MarkdownHtmlOptions {
  rebasePath?: (rawPath: string) => string;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Validate a link or media URL using browser-compatible WHATWG URL parsing.
 * Allows `http:`, `https:`, `mailto:`, `cursor:`, fragment anchors (`#...`),
 * and relative paths that do not change authority. Rejects control characters,
 * backslash/protocol-relative authority shifts (`//`, `\\`, `/\`, `\/`), and unsafe schemes.
 */
export function sanitizeUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  if (trimmed.startsWith("#")) return trimmed;

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1]?.toLowerCase();
    if (!scheme || !ALLOWED_SCHEMES.has(scheme)) return undefined;
    try {
      const parsed = new URL(trimmed);
      return ALLOWED_SCHEMES.has(parsed.protocol) ? trimmed : undefined;
    } catch {
      return undefined;
    }
  }

  if (trimmed.startsWith("//") || trimmed.startsWith("\\") || trimmed.startsWith("/\\")) return undefined;
  const pathPart = trimmed.split(/[?#]/, 1)[0] ?? "";
  if (pathPart.includes("\\")) return undefined;

  try {
    const resolved = new URL(trimmed, RELATIVE_URL_BASE);
    if (resolved.origin !== "https://atif.invalid") return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

/** Convert common Markdown constructs to safe HTML with raw HTML escaped. */
export function markdownToHtml(source: string, options: MarkdownHtmlOptions = {}): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1] ?? "```";
      const fenceChar = fence[0] ?? "`";
      const info = (fenceMatch[2] ?? "").trim().split(/\s+/)[0] ?? "";
      const closeRe = new RegExp(`^ {0,3}${escapeRegex(fenceChar)}{${fence.length},}[ \\t]*$`);
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !closeRe.test(lines[index] ?? "")) {
        codeLines.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) index += 1;
      const safeLang = info.toLowerCase().replace(/[^a-z0-9_-]/g, "");
      const classAttr = safeLang ? ` class="language-${safeLang}"` : "";
      blocks.push(`<pre><code${classAttr}>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 1;
      const text = headingMatch[2] ?? "";
      blocks.push(`<h${level}>${renderInline(text, options, false)}</h${level}>`);
      index += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push("<hr>");
      index += 1;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && BLOCKQUOTE_RE.test(lines[index] ?? "")) {
        quoteLines.push((lines[index] ?? "").replace(BLOCKQUOTE_RE, ""));
        index += 1;
      }
      blocks.push(`<blockquote>${markdownToHtml(quoteLines.join("\n"), options)}</blockquote>`);
      continue;
    }

    const nextLine = lines[index + 1];
    if (line.includes("|") && nextLine !== undefined && TABLE_SEP_RE.test(nextLine.trim())) {
      const headerCells = splitTableRow(line);
      const bodyRows: string[][] = [];
      index += 2;
      while (index < lines.length) {
        const rowLine = lines[index] ?? "";
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        bodyRows.push(splitTableRow(rowLine));
        index += 1;
      }
      const headHtml = `<thead><tr>${headerCells.map((cell) => `<th>${renderInline(cell, options, false)}</th>`).join("")}</tr></thead>`;
      const bodyHtml =
        bodyRows.length > 0
          ? `<tbody>${bodyRows
              .map(
                (cells) => `<tr>${cells.map((cell) => `<td>${renderInline(cell, options, false)}</td>`).join("")}</tr>`,
              )
              .join("")}</tbody>`
          : "";
      blocks.push(`<table>${headHtml}${bodyHtml}</table>`);
      continue;
    }

    const listMatch = matchListItem(line);
    if (listMatch) {
      const result = parseList(lines, index, listMatch.indent, listMatch.ordered, listMatch.start, options);
      blocks.push(result.html);
      index = result.nextIndex;
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? "";
      if (!current.trim()) break;
      if (paragraphLines.length > 0 && startsNewBlock(lines, index)) break;
      paragraphLines.push(current);
      index += 1;
    }
    blocks.push(`<p>${renderInline(paragraphLines.join("\n"), options, false)}</p>`);
  }

  return blocks.join("\n");
}

function startsNewBlock(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (FENCE_OPEN_RE.test(line) || HEADING_RE.test(line) || HR_RE.test(line) || BLOCKQUOTE_RE.test(line)) {
    return true;
  }
  if (matchListItem(line)) return true;
  const nextLine = lines[index + 1];
  return line.includes("|") && nextLine !== undefined && TABLE_SEP_RE.test(nextLine.trim());
}

function matchListItem(line: string): { indent: number; ordered: boolean; start?: number; text: string } | undefined {
  const ul = UL_ITEM_RE.exec(line);
  if (ul) return { indent: ul[1]?.length ?? 0, ordered: false, text: ul[3] ?? "" };
  const ol = OL_ITEM_RE.exec(line);
  if (ol) return { indent: ol[1]?.length ?? 0, ordered: true, start: Number(ol[2]), text: ol[3] ?? "" };
  return undefined;
}

function parseList(
  lines: string[],
  startIndex: number,
  baseIndent: number,
  ordered: boolean,
  start: number | undefined,
  options: MarkdownHtmlOptions,
): { html: string; nextIndex: number } {
  const items: string[] = [];
  let index = startIndex;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.trim()) break;
    const match = matchListItem(line);
    if (!match || match.indent !== baseIndent || match.ordered !== ordered) break;

    let itemHtml = renderInline(match.text, options, false);
    index += 1;

    while (index < lines.length) {
      const next = lines[index] ?? "";
      if (!next.trim()) break;
      const nested = matchListItem(next);
      if (nested && nested.indent > baseIndent) {
        const sub = parseList(lines, index, nested.indent, nested.ordered, nested.start, options);
        itemHtml += sub.html;
        index = sub.nextIndex;
        continue;
      }
      if (nested) break;
      if (leadingSpaces(next) > baseIndent) {
        itemHtml += `\n${renderInline(next.trim(), options, false)}`;
        index += 1;
        continue;
      }
      break;
    }

    items.push(`<li>${itemHtml}</li>`);
  }

  const tag = ordered ? "ol" : "ul";
  const startAttr = ordered && start !== undefined && start !== 1 ? ` start="${start}"` : "";
  return { html: `<${tag}${startAttr}>${items.join("")}</${tag}>`, nextIndex: index };
}

function leadingSpaces(line: string): number {
  let count = 0;
  while (count < line.length && line[count] === " ") count += 1;
  return count;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

const EMPHASIS_DELIMS: ReadonlyArray<{ delim: string; tag: string; wordBoundary: boolean }> = [
  { delim: "**", tag: "strong", wordBoundary: false },
  { delim: "__", tag: "strong", wordBoundary: true },
  { delim: "~~", tag: "del", wordBoundary: false },
  { delim: "*", tag: "em", wordBoundary: false },
  { delim: "_", tag: "em", wordBoundary: true },
];

/**
 * Single-pass inline scanner that keeps raw text, attributes, and emitted HTML elements
 * strictly separate without placeholder substitution.
 */
function renderInline(raw: string, options: MarkdownHtmlOptions, inLink: boolean): string {
  let out = "";
  let textBuf = "";
  let i = 0;

  const flushText = (): void => {
    if (!textBuf) return;
    out += escapeHtml(textBuf);
    textBuf = "";
  };

  while (i < raw.length) {
    const ch = raw[i];

    // 1. Inline code span
    if (ch === "`") {
      const span = scanCodeSpan(raw, i);
      if (span) {
        flushText();
        out += `<code>${escapeHtml(span.content)}</code>`;
        i = span.nextIndex;
        continue;
      }
      textBuf += "`";
      i += 1;
      continue;
    }

    // 2. Cursor visualization tag
    if (ch === "<") {
      const vizMatch = CURSOR_CONTENT_AT_START_RE.exec(raw.slice(i));
      if (vizMatch) {
        const attrs = vizMatch[1] ?? "";
        const srcMatch = VISUALIZATION_KIND_RE.test(attrs) ? VISUALIZATION_SRC_RE.exec(attrs) : null;
        const rawSrc = srcMatch?.[1]?.trim();
        if (rawSrc) {
          flushText();
          const rebased = options.rebasePath ? options.rebasePath(rawSrc) : rawSrc;
          const label = basenameOf(rawSrc);
          const safe = sanitizeUrl(rebased);
          if (safe && !inLink) {
            out += `<a class="viz-link" href="${escapeHtml(safe)}">Visualization: ${escapeHtml(label)}</a>`;
          } else {
            out += `<span class="viz-link">Visualization: ${escapeHtml(label)}</span>`;
          }
          i += vizMatch[0].length;
          continue;
        }
      }
      textBuf += "<";
      i += 1;
      continue;
    }

    // 3. Image ![alt](dest) — alt stays literal plain text inside the attribute
    if (ch === "!" && raw[i + 1] === "[") {
      const parsed = scanLinkOrImage(raw, i + 1);
      if (parsed) {
        flushText();
        const safe = sanitizeUrl(parsed.url);
        if (safe) {
          out += `<img src="${escapeHtml(safe)}" alt="${escapeHtml(parsed.label)}">`;
        } else {
          out += escapeHtml(parsed.label);
        }
        i = parsed.nextIndex;
        continue;
      }
      textBuf += "!";
      i += 1;
      continue;
    }

    // 4. Link [label](dest)
    if (ch === "[" && !inLink) {
      const parsed = scanLinkOrImage(raw, i);
      if (parsed && parsed.label.length > 0) {
        flushText();
        const renderedLabel = renderInline(parsed.label, options, true);
        const safe = sanitizeUrl(parsed.url);
        if (safe) {
          const rel = /^https?:/i.test(safe) ? ' rel="noopener noreferrer"' : "";
          out += `<a href="${escapeHtml(safe)}"${rel}>${renderedLabel}</a>`;
        } else {
          out += renderedLabel;
        }
        i = parsed.nextIndex;
        continue;
      }
      textBuf += "[";
      i += 1;
      continue;
    }

    // 5. Emphasis, strong, and strikethrough spans (may wrap inline code and links)
    if (ch === "*" || ch === "_" || ch === "~") {
      const matched = matchEmphasis(raw, i);
      if (matched) {
        flushText();
        out += `<${matched.tag}>${renderInline(matched.inner, options, inLink)}</${matched.tag}>`;
        i = matched.nextIndex;
        continue;
      }
      const runLen = ch === "~" && raw[i + 1] === "~" ? 2 : raw[i + 1] === ch && raw[i + 2] !== ch ? 2 : 1;
      textBuf += raw.slice(i, i + runLen);
      i += runLen;
      continue;
    }

    textBuf += ch;
    i += 1;
  }

  flushText();
  return out;
}

function matchEmphasis(input: string, start: number): { tag: string; inner: string; nextIndex: number } | undefined {
  for (const spec of EMPHASIS_DELIMS) {
    if (!input.startsWith(spec.delim, start)) continue;
    const found = scanDelimited(input, start, spec.delim, spec.wordBoundary);
    if (found) return { tag: spec.tag, inner: found.inner, nextIndex: found.nextIndex };
    // An unmatched double delimiter (such as `**` or `__`) should stay literal rather than splitting into single `*`/`_`.
    if (spec.delim.length === 2) return undefined;
  }
  return undefined;
}

function scanDelimited(
  input: string,
  start: number,
  delim: string,
  wordBoundary: boolean,
): { inner: string; nextIndex: number } | undefined {
  const afterOpen = input[start + delim.length];
  if (!afterOpen || /\s/.test(afterOpen)) return undefined;
  if (wordBoundary && start > 0 && /\w/.test(input[start - 1] ?? "")) return undefined;

  let pos = start + delim.length;
  while (pos < input.length) {
    const ch = input[pos];
    if (ch === "`") {
      const span = scanCodeSpan(input, pos);
      if (span) {
        pos = span.nextIndex;
        continue;
      }
    } else if (ch === "!" && input[pos + 1] === "[") {
      const img = scanLinkOrImage(input, pos + 1);
      if (img) {
        pos = img.nextIndex;
        continue;
      }
    } else if (ch === "[") {
      const link = scanLinkOrImage(input, pos);
      if (link) {
        pos = link.nextIndex;
        continue;
      }
    }

    if (input.startsWith(delim, pos)) {
      if (delim.length === 1 && input[pos + 1] === delim) {
        pos += 2;
        continue;
      }
      if (
        delim.length === 2 &&
        input[start + 2] === delim[0] &&
        input[pos + 2] === delim[0] &&
        input[pos + 3] !== delim[0]
      ) {
        pos += 1;
      }
      const beforeClose = input[pos - 1] ?? "";
      const closeEnd = pos + delim.length;
      const validBoundary = !wordBoundary || closeEnd >= input.length || !/\w/.test(input[closeEnd] ?? "");
      if (pos > start + delim.length && !/\s/.test(beforeClose) && validBoundary) {
        return { inner: input.slice(start + delim.length, pos), nextIndex: closeEnd };
      }
    }

    pos += 1;
  }

  return undefined;
}

function scanCodeSpan(input: string, start: number): { content: string; nextIndex: number } | undefined {
  let ticks = 0;
  while (start + ticks < input.length && input[start + ticks] === "`") ticks += 1;
  const opener = "`".repeat(ticks);
  let search = start + ticks;
  while (search < input.length) {
    const pos = input.indexOf(opener, search);
    if (pos === -1) return undefined;
    const before = pos > 0 ? input[pos - 1] : "";
    const after = pos + ticks < input.length ? input[pos + ticks] : "";
    if (before !== "`" && after !== "`") {
      let content = input.slice(start + ticks, pos);
      if (content.length >= 2 && content.startsWith(" ") && content.endsWith(" ") && content.trim().length > 0) {
        content = content.slice(1, -1);
      }
      return { content, nextIndex: pos + ticks };
    }
    search = pos + 1;
  }
  return undefined;
}

/**
 * Scan `[label](destination)` starting at `[`. Supports escaped brackets/parentheses,
 * balanced parentheses in destination URLs such as `Diagram_(sample)`, and `<angle>` destinations.
 */
function scanLinkOrImage(
  input: string,
  openBracket: number,
): { label: string; url: string; nextIndex: number } | undefined {
  let i = openBracket + 1;
  let bracketDepth = 1;
  while (i < input.length && bracketDepth > 0) {
    const ch = input[i];
    if (ch === "\\" && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (ch === "[") bracketDepth += 1;
    else if (ch === "]") bracketDepth -= 1;
    i += 1;
  }
  if (bracketDepth !== 0) return undefined;
  const closeBracket = i - 1;
  if (input[i] !== "(") return undefined;
  const label = input.slice(openBracket + 1, closeBracket);

  i += 1;
  while (i < input.length && (input[i] === " " || input[i] === "\t")) i += 1;
  if (i >= input.length) return undefined;

  if (input[i] === "<") {
    const closeAngle = input.indexOf(">", i + 1);
    if (closeAngle === -1 || input.slice(i + 1, closeAngle).includes("\n")) return undefined;
    const url = input.slice(i + 1, closeAngle);
    let end = closeAngle + 1;
    while (end < input.length && (input[end] === " " || input[end] === "\t")) end += 1;
    if (input[end] !== ")") return undefined;
    return { label, url, nextIndex: end + 1 };
  }

  let url = "";
  let parenDepth = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === "\n") return undefined;
    if (ch === "\\" && i + 1 < input.length) {
      url += input[i + 1];
      i += 2;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      url += ch;
      i += 1;
      continue;
    }
    if (ch === ")") {
      if (parenDepth === 0) {
        return { label, url: url.trim(), nextIndex: i + 1 };
      }
      parenDepth -= 1;
      url += ch;
      i += 1;
      continue;
    }
    url += ch;
    i += 1;
  }
  return undefined;
}

function basenameOf(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
