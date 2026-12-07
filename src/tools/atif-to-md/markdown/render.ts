import type { ContentPart, ObservationResult, Step, ToolCall, Trajectory } from "../../../commons/atif/types.js";
import {
  escapeMarkdownLinkLabel,
  formatMetricsSummary,
  formatSessionLabel,
  formatTurnTimestamp,
  rebaseMediaPath,
  trimOuterBlankLines,
} from "../../../commons/trajectory/format.js";
import {
  atifToolsBag,
  buildTrajectoryTree,
  preorder,
  stepSelection,
  type TrajectoryNode,
} from "../../../commons/trajectory/tree.js";
import type { MarkdownOptions } from "./types.js";

const CURSOR_CONTENT_TAG_RE = /<cursor-content\b([^>]*)>(?:<\/cursor-content>)?/gi;
const VISUALIZATION_KIND_RE = /\bkind="visualization"/i;
const VISUALIZATION_SRC_RE = /\bsrc="([^"]+)"/i;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;

/** Render a validated ATIF-v1.8 trajectory as tool-agnostic pure Markdown with no raw HTML tags. */
export function trajectoryToMarkdown(trajectory: Trajectory, options: MarkdownOptions): string {
  const root = buildTrajectoryTree(trajectory, options);
  const nodes = preorder(root);
  const sections = nodes.map((node, index) => renderNode(node, index === 0 ? trajectory : undefined, options));
  return `${sections.join("\n\n---\n\n")}\n`;
}

function renderNode(node: TrajectoryNode, rootTrajectory: Trajectory | undefined, options: MarkdownOptions): string {
  const blocks: string[] = [];
  blocks.push(renderHeading(node, rootTrajectory !== undefined, options));
  if (rootTrajectory) {
    const metadata = renderRootMetadata(rootTrajectory);
    if (metadata) blocks.push(metadata);
  }
  if (node.quote) blocks.push(quoteBlock(node.quote));
  for (const step of node.steps) {
    const rendered = renderStep(step, node, options);
    if (rendered) blocks.push(rendered);
  }
  return blocks.join("\n\n");
}

function renderHeading(node: TrajectoryNode, isRoot: boolean, options: MarkdownOptions): string {
  const hashes = "#".repeat(Math.min(node.depth + 1, 6));
  if (node.kind === "branch") {
    const stamp = formatTurnTimestamp(node.firstTimestamp, options.timeZone);
    return stamp ? `${hashes} Branch · ${stamp}` : `${hashes} Branch`;
  }
  const sessionLabel = formatSessionLabel(node, options.deeplinks);
  if (sessionLabel?.href) {
    return `${hashes} [${escapeMarkdownLinkLabel(sessionLabel.label)}](${formatMarkdownDestination(sessionLabel.href)})`;
  }
  const fallback = isRoot ? "Session" : "Subagent";
  return `${hashes} ${sessionLabel?.label ?? fallback}`;
}

function renderRootMetadata(trajectory: Trajectory): string | undefined {
  const items: string[] = [];
  items.push(`- Agent: ${trajectory.agent.name} ${trajectory.agent.version}`);
  if (trajectory.agent.model_name) items.push(`- Model: ${trajectory.agent.model_name}`);
  const workspace = atifToolsBag(trajectory.extra)?.["workspace"];
  if (typeof workspace === "string" && workspace.length > 0) items.push(`- Workspace: \`${workspace}\``);
  const metrics = formatMetricsSummary(trajectory.final_metrics);
  if (metrics) items.push(`- Metrics: ${metrics}`);
  return items.length > 0 ? items.join("\n") : undefined;
}

function renderStep(step: Step, node: TrajectoryNode, options: MarkdownOptions): string | undefined {
  if (step.source === "user") return renderUserStep(step, node, options);
  if (step.source === "system") return renderSystemStep(step, options);

  const parts: string[] = [];
  if (options.includeThinking && step.reasoning_content?.trim()) {
    parts.push(`*Thinking*\n\n${step.reasoning_content.trim()}`);
  }
  const message = renderMessage(step.message, options).trim();
  if (message) parts.push(message);
  if (options.includeTools) {
    const tools = renderToolsAndObservations(step.tool_calls ?? [], step.observation?.results ?? [], options);
    if (tools) parts.push(tools);
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

function renderUserStep(step: Step, node: TrajectoryNode, options: MarkdownOptions): string {
  const parts: string[] = [];
  const selection = stepSelection(step);
  if (selection && step.step_id !== node.quoteStepId) {
    parts.push(quoteBlock(selection));
  }
  const bodyText = renderMessage(step.message, options).trim();
  const stamp = formatTurnTimestamp(step.timestamp, options.timeZone);
  const header = stamp ? `> **User** · ${stamp}` : "> **User**";
  const body = quoteBlock(bodyText);
  parts.push(body ? `${header}\n${body}` : header);
  return parts.join("\n\n");
}

function renderSystemStep(step: Step, options: MarkdownOptions): string | undefined {
  const bodyText = renderMessage(step.message, options).trim();
  if (!bodyText) return undefined;
  const stamp = formatTurnTimestamp(step.timestamp, options.timeZone);
  const header = stamp ? `> **System** · ${stamp}` : "> **System**";
  return `${header}\n${quoteBlock(bodyText)}`;
}

function renderToolsAndObservations(calls: ToolCall[], results: ObservationResult[], options: MarkdownOptions): string {
  const knownCallIds = new Set(calls.map((call) => call.tool_call_id));
  const byCallId = new Map<string, ObservationResult[]>();
  const detached: ObservationResult[] = [];

  for (const result of results) {
    if (result.source_call_id && knownCallIds.has(result.source_call_id)) {
      const list = byCallId.get(result.source_call_id) ?? [];
      list.push(result);
      byCallId.set(result.source_call_id, list);
    } else {
      detached.push(result);
    }
  }

  const blocks: string[] = [];
  for (const call of calls) {
    const argsJson = JSON.stringify(call.arguments, null, 2);
    const lines = [`**Tool** \`${call.function_name}\``, "", fencedBlock(argsJson, "json")];
    for (const obs of byCallId.get(call.tool_call_id) ?? []) {
      const rendered = renderObservation(obs.content, options);
      if (rendered) lines.push("", rendered);
    }
    blocks.push(lines.join("\n"));
  }

  for (const obs of detached) {
    const rendered = renderObservation(obs.content, options);
    if (rendered) blocks.push(`**Observation**\n\n${rendered}`);
  }

  return blocks.join("\n\n");
}

function renderObservation(
  content: string | ContentPart[] | null | undefined,
  options: MarkdownOptions,
): string | undefined {
  if (content === undefined || content === null) return undefined;
  if (typeof content === "string") {
    if (!content.trim()) return undefined;
    return fencedBlock(trimOuterBlankLines(content));
  }
  const blocks: string[] = [];
  let textBuf = "";
  const flushText = (): void => {
    if (textBuf.trim()) blocks.push(fencedBlock(trimOuterBlankLines(textBuf)));
    textBuf = "";
  };
  for (const part of content) {
    if (part.type === "text") {
      textBuf += part.text;
      continue;
    }
    flushText();
    blocks.push(renderMediaPart(part, options));
  }
  flushText();
  return blocks.length > 0 ? blocks.join("\n\n") : undefined;
}

function renderMessage(message: string | ContentPart[], options: MarkdownOptions): string {
  if (typeof message === "string") return rewriteVisualizations(message, options);
  return message
    .map((part) => {
      if (part.type === "text") return rewriteVisualizations(part.text, options);
      return renderMediaPart(part, options);
    })
    .join("");
}

function renderMediaPart(part: Exclude<ContentPart, { type: "text" }>, options: MarkdownOptions): string {
  const rebased = rebaseMediaPath(part.source.path, options.mediaBaseDir, options.outputBaseDir);
  const dest = formatMarkdownDestination(rebased);
  return part.type === "image" ? `![image](${dest})` : `[audio](${dest})`;
}

/**
 * Convert Cursor `<cursor-content kind="visualization" src="...">` tags outside fenced
 * and inline code spans into standard pure Markdown links.
 */
function rewriteVisualizations(text: string, options: MarkdownOptions): string {
  if (!text.includes("<cursor-content")) return text;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let activeFenceChar = "";
  let activeFenceLen = 0;

  for (const line of lines) {
    if (activeFenceChar) {
      out.push(line);
      const closeRe = new RegExp(`^ {0,3}${activeFenceChar === "~" ? "~" : "`"}{${activeFenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        activeFenceChar = "";
        activeFenceLen = 0;
      }
      continue;
    }
    const open = FENCE_OPEN_RE.exec(line);
    if (open) {
      const fence = open[1] ?? "```";
      activeFenceChar = fence[0] ?? "`";
      activeFenceLen = fence.length;
      out.push(line);
      continue;
    }
    out.push(rewriteInlineVisualizations(line, options));
  }
  return out.join("\n");
}

function rewriteInlineVisualizations(line: string, options: MarkdownOptions): string {
  if (!line.includes("<cursor-content")) return line;
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      let ticks = 0;
      while (i + ticks < line.length && line[i + ticks] === "`") ticks += 1;
      const opener = "`".repeat(ticks);
      let search = i + ticks;
      let found = -1;
      while (search < line.length) {
        const pos = line.indexOf(opener, search);
        if (pos === -1) break;
        const before = pos > 0 ? line[pos - 1] : "";
        const after = pos + ticks < line.length ? line[pos + ticks] : "";
        if (before !== "`" && after !== "`") {
          found = pos;
          break;
        }
        search = pos + 1;
      }
      if (found !== -1) {
        out += line.slice(i, found + ticks);
        i = found + ticks;
        continue;
      }
      out += opener;
      i += ticks;
      continue;
    }
    const rest = line.slice(i);
    CURSOR_CONTENT_TAG_RE.lastIndex = 0;
    const match = CURSOR_CONTENT_TAG_RE.exec(rest);
    if (match && match.index === 0) {
      const attrs = match[1] ?? "";
      const srcMatch = VISUALIZATION_KIND_RE.test(attrs) ? VISUALIZATION_SRC_RE.exec(attrs) : null;
      const rawSrc = srcMatch?.[1]?.trim();
      if (rawSrc) {
        const rebased = rebaseMediaPath(rawSrc, options.mediaBaseDir, options.outputBaseDir);
        const label = escapeMarkdownLinkLabel(`Visualization: ${basenameOf(rawSrc)}`);
        out += `[${label}](${formatMarkdownDestination(rebased)})`;
        i += match[0].length;
        continue;
      }
    }
    out += line[i];
    i += 1;
  }
  return out;
}

function formatMarkdownDestination(dest: string): string {
  if (/[\s()<>]/.test(dest)) {
    const escaped = dest.replace(/</g, "%3C").replace(/>/g, "%3E");
    return `<${escaped}>`;
  }
  return dest;
}

function basenameOf(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function quoteBlock(text: string): string {
  const trimmed = text.replace(/^\n+|\n+$/g, "");
  if (!trimmed) return "";
  return trimmed
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

function fencedBlock(content: string, language = ""): string {
  let maxRun = 0;
  let current = 0;
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === "`") {
      current += 1;
      if (current > maxRun) maxRun = current;
    } else {
      current = 0;
    }
  }
  const fence = "`".repeat(Math.max(3, maxRun + 1));
  return `${fence}${language}\n${content}\n${fence}`;
}
