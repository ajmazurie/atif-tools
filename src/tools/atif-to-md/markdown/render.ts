import type { ContentPart, ObservationResult, Step, ToolCall, Trajectory } from "../../../commons/atif/types.js";
import {
  basenameOf,
  CURSOR_CONTENT_AT_START_RE,
  escapeMarkdownLinkLabel,
  extractVisualizationSrc,
  formatMetricsSummary,
  formatSessionLabel,
  formatTurnTimestamp,
  quoteBlock,
  rebaseMediaPath,
  scanInlineCodeSpan,
  trimOuterBlankLines,
  type DocumentOptions,
} from "../../../commons/trajectory/format.js";
import {
  atifToolsBag,
  buildTrajectoryTree,
  preorder,
  stepSelection,
  type TrajectoryNode,
} from "../../../commons/trajectory/tree.js";

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;

/** Render a validated ATIF-v1.8 trajectory as tool-agnostic pure Markdown with no raw HTML tags. */
export function trajectoryToMarkdown(trajectory: Trajectory, options: DocumentOptions): string {
  const root = buildTrajectoryTree(trajectory, options);
  const nodes = preorder(root);
  const sections = nodes.map((node, index) => renderNode(node, index === 0 ? trajectory : undefined, options));
  return `${sections.join("\n\n---\n\n")}\n`;
}

function renderNode(node: TrajectoryNode, rootTrajectory: Trajectory | undefined, options: DocumentOptions): string {
  const blocks: string[] = [];
  blocks.push(renderHeading(node, rootTrajectory !== undefined, options));
  if (rootTrajectory) blocks.push(renderRootMetadata(rootTrajectory));
  if (node.quote) blocks.push(quoteBlock(node.quote));
  for (const step of node.steps) {
    const rendered = renderStep(step, node, options);
    if (rendered) blocks.push(rendered);
  }
  return blocks.join("\n\n");
}

function renderHeading(node: TrajectoryNode, isRoot: boolean, options: DocumentOptions): string {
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

function renderRootMetadata(trajectory: Trajectory): string {
  const items: string[] = [`- Agent: ${trajectory.agent.name} ${trajectory.agent.version}`];
  if (trajectory.agent.model_name) items.push(`- Model: ${trajectory.agent.model_name}`);
  const workspace = atifToolsBag(trajectory.extra)?.["workspace"];
  if (typeof workspace === "string" && workspace.length > 0) items.push(`- Workspace: \`${workspace}\``);
  const metrics = formatMetricsSummary(trajectory.final_metrics);
  if (metrics) items.push(`- Metrics: ${metrics}`);
  return items.join("\n");
}

function renderStep(step: Step, node: TrajectoryNode, options: DocumentOptions): string | undefined {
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

function renderUserStep(step: Step, node: TrajectoryNode, options: DocumentOptions): string {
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

function renderSystemStep(step: Step, options: DocumentOptions): string | undefined {
  const bodyText = renderMessage(step.message, options).trim();
  if (!bodyText) return undefined;
  const stamp = formatTurnTimestamp(step.timestamp, options.timeZone);
  const header = stamp ? `> **System** · ${stamp}` : "> **System**";
  return `${header}\n${quoteBlock(bodyText)}`;
}

function renderToolsAndObservations(calls: ToolCall[], results: ObservationResult[], options: DocumentOptions): string {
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
  options: DocumentOptions,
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

function renderMessage(message: string | ContentPart[], options: DocumentOptions): string {
  if (typeof message === "string") return rewriteVisualizations(message, options);
  return message
    .map((part) => {
      if (part.type === "text") return rewriteVisualizations(part.text, options);
      return renderMediaPart(part, options);
    })
    .join("");
}

function renderMediaPart(part: Exclude<ContentPart, { type: "text" }>, options: DocumentOptions): string {
  const rebased = rebaseMediaPath(part.source.path, options.mediaBaseDir, options.outputBaseDir);
  const dest = formatMarkdownDestination(rebased);
  return part.type === "image" ? `![image](${dest})` : `[audio](${dest})`;
}

/**
 * Convert Cursor `<cursor-content kind="visualization" src="...">` tags outside fenced
 * and inline code spans into standard pure Markdown links.
 */
function rewriteVisualizations(text: string, options: DocumentOptions): string {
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

function rewriteInlineVisualizations(line: string, options: DocumentOptions): string {
  if (!line.includes("<cursor-content")) return line;
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      const span = scanInlineCodeSpan(line, i);
      if (span) {
        out += line.slice(i, span.nextIndex);
        i = span.nextIndex;
        continue;
      }
      while (i < line.length && line[i] === "`") {
        out += "`";
        i += 1;
      }
      continue;
    }
    if (line[i] === "<") {
      const match = CURSOR_CONTENT_AT_START_RE.exec(line.slice(i));
      const rawSrc = match ? extractVisualizationSrc(match[1] ?? "") : undefined;
      if (match && rawSrc) {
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
