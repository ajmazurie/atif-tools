import type { ContentPart, ObservationResult, Step, ToolCall, Trajectory } from "../../../commons/atif/types.js";
import { ToolError } from "../../../commons/errors.js";
import { buildCardTree, cardTitle, edgeId, preorder, type Card } from "./layout.js";
import { validateCanvas, type CanvasFile, type CanvasOptions, type CanvasTextNode } from "./types.js";

/**
 * Lay the trajectory out from left to right. Each branch level moves down by `depthStep`.
 * User turns use `userStyle`. Tool calls and thinking are omitted unless the options ask for them.
 */
export function trajectoryToCanvas(trajectory: Trajectory, options: CanvasOptions): CanvasFile {
  const cards = preorder(buildCardTree(trajectory, options));
  const canvas: CanvasFile = {
    nodes: cards.map((card, index) => renderNode(card, index, options)),
    edges: cards.flatMap((card) => {
      if (!card.parent) return [];
      return [
        {
          id: edgeId(card.parent.id, card.id),
          fromNode: card.parent.id,
          fromSide: "top" as const,
          toNode: card.id,
          toSide: "top" as const,
        },
      ];
    }),
  };
  const errors = validateCanvas(canvas);
  if (errors.length > 0) throw new ToolError(4, errors.join("\n"));
  return canvas;
}

/** Format an ISO timestamp as `Jan 2, 3:04 PM` in `timeZone`. An invalid time or zone yields an empty string. */
export function formatTurnTimestamp(iso: string | undefined, timeZone: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).formatToParts(date);
  } catch {
    return "";
  }
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? "";
  const month = get("month");
  const day = get("day");
  const hour = get("hour");
  const minute = get("minute");
  const period = get("dayPeriod").toUpperCase();
  if (!month || !day || !hour || !minute || !period) return "";
  return `${month} ${day}, ${hour}:${minute} ${period}`;
}

function renderNode(card: Card, index: number, options: CanvasOptions): CanvasTextNode {
  const node: CanvasTextNode = {
    id: card.id,
    type: "text",
    x: index * (options.width + options.gap),
    y: card.depth * options.depthStep,
    width: options.width,
    height: options.height,
    text: renderCard(card, options),
  };
  if (options.color) node.color = options.color;
  return node;
}

function renderCard(card: Card, options: CanvasOptions): string {
  const blocks: string[] = [];
  const header = renderHeader(card, options);
  if (header) blocks.push(header);
  if (card.quote) blocks.push(quoteBlock(card.quote));
  for (const step of card.steps) {
    const block = renderStep(step, options);
    if (block) blocks.push(block);
  }
  return blocks.join("\n\n");
}

/**
 * A session title is a Markdown link when deeplinks are on and a deeplink is present,
 * falling back to `Session <first-8-chars>` when untitled and escaping brackets in the label.
 * Otherwise the title is bold. A branch card has no header.
 */
function renderHeader(card: Card, options: CanvasOptions): string | undefined {
  const label = cardTitle(card);
  if (!label) return undefined;
  if (options.deeplinks && card.deeplink) {
    const escaped = label.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
    return `[${escaped}](${card.deeplink})`;
  }
  return `**${label}**`;
}

function renderStep(step: Step, options: CanvasOptions): string | undefined {
  if (step.source === "user") return renderUser(step, options);
  const parts: string[] = [];
  if (options.includeThinking && step.reasoning_content?.trim()) {
    parts.push(`*Thinking*\n\n${step.reasoning_content.trim()}`);
  }
  const message = renderMessage(step.message).trim();
  if (message) parts.push(message);
  if (options.includeTools) {
    const tools = renderTools(step.tool_calls ?? [], step.observation?.results ?? []);
    if (tools) parts.push(tools);
  }
  if (parts.length === 0) return undefined;
  return parts.join("\n\n");
}

function renderUser(step: Step, options: CanvasOptions): string {
  const stamp = formatTurnTimestamp(step.timestamp, options.timeZone);
  const prompt = renderMessage(step.message).trim();
  if (options.userStyle === "heading") {
    const heading = stamp ? `### User · ${stamp}` : "### User";
    return prompt ? `${heading}\n\n${prompt}` : heading;
  }
  const headerLabel = stamp ? `**User** · ${stamp}` : "**User**";
  const header = options.userStyle === "blockquote" ? `> ${headerLabel}` : `> [!note|center] ${headerLabel}`;
  const body = quoteBlock(prompt);
  return body ? `${header}\n${body}` : header;
}

function renderTools(calls: ToolCall[], results: ObservationResult[]): string {
  const byId = new Map<string, ObservationResult>();
  for (const result of results) {
    if (result.source_call_id) byId.set(result.source_call_id, result);
  }
  return calls
    .map((call) => {
      const lines = [
        `**Tool** \`${call.function_name}\``,
        "",
        "```json",
        JSON.stringify(call.arguments, null, 2),
        "```",
      ];
      const content = byId.get(call.tool_call_id)?.content;
      if (typeof content === "string" && content.trim()) lines.push("", content.trim());
      else if (Array.isArray(content)) {
        const rendered = renderMessage(content).trim();
        if (rendered) lines.push("", rendered);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}

function renderMessage(message: string | ContentPart[]): string {
  if (typeof message === "string") return message;
  return message.map((part) => (part.type === "text" ? part.text : `[${part.type}](${part.source.path})`)).join("");
}

function quoteBlock(text: string): string {
  const trimmed = text.replace(/^\n+|\n+$/g, "");
  if (!trimmed) return "";
  return trimmed
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}
