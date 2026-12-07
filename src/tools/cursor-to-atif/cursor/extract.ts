import type { DatabaseSync } from "node:sqlite";

import type {
  AtifToolsStepExtra,
  AtifToolsTrajectoryExtra,
  JsonObject,
  ObservationResult,
  Step,
  ToolCall,
  Trajectory,
} from "../../../commons/atif/types.js";
import { isPlainObject } from "../../../commons/atif/validate.js";
import { ToolError } from "../../../commons/errors.js";
import {
  headerBubbleOrder,
  loadBubbles,
  loadComposerData,
  loadComposerIndex,
  type BubbleRecord,
  type ComposerRecord,
  type ToolFormerData,
} from "./db.js";

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const SYSTEM_BLOCK_SOURCE = String.raw`<(?:timestamp|system_reminder|system_notification|attached_files|side_chat_boundary|user_info|open_and_recently_viewed_files|git_status)\b[^>]*>.*?<\/(?:timestamp|system_reminder|system_notification|attached_files|side_chat_boundary|user_info|open_and_recently_viewed_files|git_status)>`;
const CHAT_SELECTION_RE = /^```chat_selection\nagent_id:\s*([0-9a-f-]+)\nselected_text:\n(.*?)\n```\s*/is;
const CURSOR_CONTENT_TAG_RE = /<cursor-content\b([^>]*)>(?:<\/cursor-content>)?/gi;
const VISUALIZATION_KIND_RE = /\bkind="visualization"/i;
const VISUALIZATION_SRC_RE = /\bsrc="([^"]+)"/i;

/**
 * Controls one tree walk or export.
 * Side-chats are included unless `includeChildren` is false.
 * `includeSubagents` adds every other subagent type.
 */
export interface ExportOptions {
  includeTools: boolean;
  includeThinking: boolean;
  includeSubagents: boolean;
  includeChildren: boolean;
  cursorVersion: string;
}

export interface SessionSummary {
  composerId: string;
  title?: string;
  workspace?: string;
  createdAt?: string;
  updatedAt?: string;
  isArchived: boolean;
  isSubagent: boolean;
  subagentType: string | null;
  parentComposerId?: string;
}

export interface TreeNode {
  composerId: string;
  title?: string;
  subagentType: string | null;
  turnCount: number;
  children: TreeNode[];
}

interface SessionNode {
  record: ComposerRecord;
  steps: Step[];
  modelName?: string;
  children: SessionNode[];
}

interface Pending {
  reasoning: string[];
  toolCalls: ToolCall[];
  observations: ObservationResult[];
  bubbleIds: string[];
  thinkingDurationMs?: number;
  turnDurationMs?: number;
  lastTimestamp?: string;
}

interface CleanedUserText {
  prompt: string;
  selection?: string;
  selectionAgent?: string;
}

/** Cursor-specific fields stored on `Trajectory.extra.cursor`. */
interface CursorTrajectoryExtra {
  created_at?: string;
  updated_at?: string;
  subagent_type?: string | null;
  is_archived?: boolean;
}

/** Cursor-specific fields stored on `Step.extra.cursor`. */
interface CursorStepExtra {
  bubble_ids?: string[];
  selection_agent?: string;
  thinking_duration_ms?: number;
  turn_duration_ms?: number;
}

/** Cursor-specific fields stored on `ToolCall.extra.cursor`. */
interface CursorToolCallExtra {
  status?: string;
}

/** Return the first UUID found in `raw`, in lowercase. */
export function parseSessionId(raw: string): string {
  const match = UUID_RE.exec(raw.trim());
  if (!match) throw new ToolError(1, `could not find a session UUID in ${JSON.stringify(raw)}`);
  return match[0].toLowerCase();
}

/** Composers ordered by most recently updated, after the archive, subagent, and workspace filters. */
export function listSessions(
  db: DatabaseSync,
  options: { workspace?: string | undefined; includeArchived: boolean; includeSubagents: boolean; limit: number },
): SessionSummary[] {
  const index = loadComposerIndex(db);
  const rows = [...index.values()].sort(byRecency);
  const filtered = rows.filter((record) => {
    if (!options.includeArchived && record.isArchived) return false;
    if (!options.includeSubagents && record.isSubagent) return false;
    if (options.workspace && !(record.workspace ?? "").includes(options.workspace)) return false;
    return true;
  });
  return filtered.slice(0, options.limit).map(toSummary);
}

/** The same session walk as `exportTrajectory`, without the ATIF conversion. */
export function buildTree(db: DatabaseSync, sessionRaw: string, options: ExportOptions): TreeNode {
  const root = walkSession(db, parseSessionId(sessionRaw), options);
  return toTreeNode(root);
}

/**
 * Read one session and the child composers selected by `options` into one ATIF-v1.8 document.
 * Embedded subagents are a flat list. Each keeps the root session id and stores its parent on
 * `extra.atif_tools.parent_trajectory_id`. When the exported steps still contain that child's tool call,
 * the matching tool result also points at the child.
 */
export function exportTrajectory(db: DatabaseSync, sessionRaw: string, options: ExportOptions): Trajectory {
  const root = walkSession(db, parseSessionId(sessionRaw), options);
  attachSubagentRefs(root);
  return toTrajectory(root, root.record.composerId, options.cursorVersion, true);
}

function walkSession(db: DatabaseSync, sessionId: string, options: ExportOptions): SessionNode {
  const index = loadComposerIndex(db, sessionId);
  const rootRecord = index.get(sessionId);
  if (!rootRecord) throw new ToolError(3, `session not found: ${sessionId}`);
  const childrenByParent = groupChildren(index);
  const visited = new Set<string>();

  const walk = (record: ComposerRecord): SessionNode | undefined => {
    if (visited.has(record.composerId)) return undefined;
    visited.add(record.composerId);
    const folded = foldSession(db, record, options);
    const node: SessionNode = { record, steps: folded.steps, children: [] };
    if (folded.modelName) node.modelName = folded.modelName;
    if (options.includeChildren) {
      const children = (childrenByParent.get(record.composerId) ?? [])
        .filter((child) => options.includeSubagents || child.subagentType === "side-chat")
        .sort(byCreated);
      for (const child of children) {
        const built = walk(child);
        if (built && built.steps.length > 0) node.children.push(built);
      }
    }
    return node;
  };

  const root = walk(rootRecord);
  if (!root || root.steps.length === 0) {
    throw new ToolError(3, `session ${sessionId} has no exportable steps`);
  }
  return root;
}

/** The agent model is the name most often recorded on user bubbles, otherwise `modelConfig.modelName`. */
function foldSession(
  db: DatabaseSync,
  record: ComposerRecord,
  options: ExportOptions,
): { steps: Step[]; modelName?: string } {
  const composerData = loadComposerData(db, record.composerId);
  const ordered = orderBubbles(loadBubbles(db, record.composerId), headerBubbleOrder(composerData));
  const folded = foldBubbles(ordered, options);
  const hinted = mostFrequent(folded.modelCounts);
  const configured = modelConfigName(composerData);
  const modelName = hinted ?? configured;
  return modelName ? { steps: folded.steps, modelName } : { steps: folded.steps };
}

/**
 * Follow `headerOrder` when it is present. A listed id emits the bubble stored under that id.
 * Ids the header omits are dropped. With no list, sort by `createdAt` and then by bubble id.
 */
function orderBubbles(bubbles: BubbleRecord[], headerOrder: string[] | undefined): BubbleRecord[] {
  if (!headerOrder) {
    return [...bubbles].sort((a, b) => {
      const time = (a.createdAt ?? "").localeCompare(b.createdAt ?? "");
      if (time !== 0) return time;
      return a.bubbleId.localeCompare(b.bubbleId);
    });
  }
  const byId = new Map<string, BubbleRecord>();
  for (const bubble of bubbles) byId.set(bubble.bubbleId, bubble);
  const ordered: BubbleRecord[] = [];
  for (const id of headerOrder) {
    const found = byId.get(id);
    if (found) ordered.push(found);
  }
  return ordered;
}

/**
 * Fold ordered bubbles into ATIF steps. A type 1 bubble flushes the open agent step, resets
 * `preceded_by_tool`, and becomes a user step unless the prompt and the selection are both empty.
 * That user bubble's model name is used on the following agent step. A type 2 bubble adds thinking
 * and tool calls, when those options are on, to the open agent step; bubbles with `toolFormerData`
 * do not emit `text`. Non-tool visible text emits the open agent step and records any embedded
 * `<cursor-content kind="visualization" src="...">` paths in `extra.atif_tools.visualizations`. The next
 * user bubble and the end of the composer flush the open step, and an empty flush emits nothing.
 * Capability type 30, or any thinking text, marks thinking. A capability type 22 bubble with no text
 * and no tool is dropped, as is any other empty agent bubble that has neither thinking nor a tool.
 * A timestamp is kept only when it is ISO 8601.
 */
function foldBubbles(
  bubbles: BubbleRecord[],
  options: ExportOptions,
): { steps: Step[]; modelCounts: Map<string, number> } {
  const steps: Step[] = [];
  const modelCounts = new Map<string, number>();
  let pending = emptyPending();
  let sawTool = false;
  let modelHint: string | undefined;
  let stepId = 1;

  const emitAgent = (message: string, timestamp: string | undefined, turnDurationMs: number | undefined): void => {
    const includeThinking = options.includeThinking && pending.reasoning.length > 0;
    const includeTools = options.includeTools && pending.toolCalls.length > 0;
    if (message.length === 0 && !includeThinking && !includeTools) {
      pending = emptyPending();
      return;
    }
    const step: Step = {
      step_id: stepId,
      source: "agent",
      message,
    };
    stepId += 1;
    const stamp = timestamp ?? pending.lastTimestamp;
    if (stamp && ISO_8601.test(stamp)) step.timestamp = stamp;
    if (modelHint) step.model_name = modelHint;
    if (includeThinking) step.reasoning_content = pending.reasoning.join("\n");
    if (includeTools) {
      step.tool_calls = pending.toolCalls;
      step.observation = { results: pending.observations };
    }
    const visualizations = message.length > 0 ? extractVisualizations(message) : [];
    const extra = stepExtra({
      bubbleIds: pending.bubbleIds,
      precededByTool: sawTool,
      thinkingDurationMs: includeThinking ? pending.thinkingDurationMs : undefined,
      turnDurationMs,
      visualizations,
    });
    if (extra) step.extra = extra;
    steps.push(step);
    if (message.length > 0) sawTool = false;
    pending = emptyPending();
  };

  for (const bubble of bubbles) {
    if (bubble.type === 1) {
      emitAgent("", pending.lastTimestamp, pending.turnDurationMs);
      sawTool = false;
      if (bubble.modelName) {
        modelHint = bubble.modelName;
        modelCounts.set(bubble.modelName, (modelCounts.get(bubble.modelName) ?? 0) + 1);
      }
      const cleaned = cleanUserText(bubble.text);
      if (!cleaned.prompt && !cleaned.selection) continue;
      const step: Step = {
        step_id: stepId,
        source: "user",
        message: cleaned.prompt,
      };
      stepId += 1;
      if (bubble.createdAt && ISO_8601.test(bubble.createdAt)) step.timestamp = bubble.createdAt;
      const extra = stepExtra({
        bubbleIds: [bubble.bubbleId],
        selection: cleaned.selection,
        selectionAgent: cleaned.selectionAgent,
      });
      if (extra) step.extra = extra;
      steps.push(step);
      continue;
    }

    if (bubble.type !== 2) continue;
    const hasTool = bubble.tool !== undefined;
    const visible = !hasTool && bubble.text.trim().length > 0;
    const thinkingFlag =
      bubble.capabilityType === 30 || (bubble.thinkingText !== undefined && bubble.thinkingText.length > 0);
    if (!visible && !hasTool && (bubble.capabilityType === 22 || !thinkingFlag)) continue;

    if (thinkingFlag) {
      if (options.includeThinking && bubble.thinkingText) pending.reasoning.push(bubble.thinkingText);
      pushId(pending, bubble.bubbleId);
      if (typeof bubble.thinkingDurationMs === "number") {
        pending.thinkingDurationMs = (pending.thinkingDurationMs ?? 0) + bubble.thinkingDurationMs;
      }
      if (bubble.createdAt) pending.lastTimestamp = bubble.createdAt;
    }
    if (hasTool && bubble.tool) {
      if (options.includeTools) {
        const call = makeToolCall(bubble.bubbleId, bubble.tool);
        pending.toolCalls.push(call);
        pending.observations.push(makeObservation(call.tool_call_id, bubble.tool.result));
      }
      pushId(pending, bubble.bubbleId);
      sawTool = true;
      if (bubble.createdAt) pending.lastTimestamp = bubble.createdAt;
    }
    if (typeof bubble.turnDurationMs === "number") pending.turnDurationMs = bubble.turnDurationMs;
    if (visible) {
      pushId(pending, bubble.bubbleId);
      emitAgent(bubble.text.trim(), bubble.createdAt, bubble.turnDurationMs ?? pending.turnDurationMs);
    }
  }

  emitAgent("", pending.lastTimestamp, pending.turnDurationMs);
  return { steps, modelCounts };
}

function stripSystemBlocks(text: string): string {
  return text.replace(new RegExp(SYSTEM_BLOCK_SOURCE, "gs"), "");
}

/**
 * Remove system blocks matched by `SYSTEM_BLOCK_SOURCE`, then split a leading chat_selection fence
 * into selection text and the remaining prompt. The agent id in that fence is lowercased.
 */
function cleanUserText(raw: string): CleanedUserText {
  const stripped = stripSystemBlocks(raw.replace(/\r\n/g, "\n")).trim();
  const match = CHAT_SELECTION_RE.exec(stripped);
  if (!match) return { prompt: stripped };
  const selectionAgent = match[1]?.toLowerCase();
  const selection = (match[2] ?? "").replace(/^\n+|\n+$/g, "");
  const prompt = stripped.slice(match[0].length).trim();
  const cleaned: CleanedUserText = { prompt };
  if (selection.length > 0) cleaned.selection = selection;
  if (selectionAgent) cleaned.selectionAgent = selectionAgent;
  return cleaned;
}

/**
 * Prefer the object at `rawArgs.args`, then a `rawArgs` object that has no `args` field, then `params`.
 * Anything else is returned as `{_raw: ...}` so the tool call still validates.
 */
function parseToolArguments(params: unknown, rawArgs: unknown): JsonObject {
  const rawObject = asJsonObject(rawArgs);
  if (rawObject && isPlainObject(rawObject["args"])) return toJsonObject(rawObject["args"]);
  if (rawObject && !("args" in rawObject)) return toJsonObject(rawObject);
  const paramsObject = asJsonObject(params);
  if (paramsObject) return toJsonObject(paramsObject);
  const raw =
    typeof rawArgs === "string"
      ? rawArgs
      : typeof params === "string"
        ? params
        : JSON.stringify(params ?? rawArgs ?? "");
  return { _raw: raw };
}

/** Use the tool call id and name from the bubble. Missing values become the bubble id and `unknown`. */
function makeToolCall(bubbleId: string, tool: ToolFormerData): ToolCall {
  const call: ToolCall = {
    tool_call_id: tool.toolCallId && tool.toolCallId.length > 0 ? tool.toolCallId : bubbleId,
    function_name: tool.name && tool.name.length > 0 ? tool.name : "unknown",
    arguments: parseToolArguments(tool.params, tool.rawArgs),
  };
  if (tool.status) {
    const cursor: CursorToolCallExtra = { status: tool.status };
    call.extra = { cursor: toJsonObject(cursor) };
  }
  return call;
}

function makeObservation(toolCallId: string, result: unknown): ObservationResult {
  const observation: ObservationResult = { source_call_id: toolCallId };
  if (result !== undefined && result !== null) {
    observation.content = typeof result === "string" ? result : JSON.stringify(result);
  }
  return observation;
}

function extractVisualizations(text: string): string[] {
  const sources: string[] = [];
  CURSOR_CONTENT_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CURSOR_CONTENT_TAG_RE.exec(text)) !== null) {
    const attrs = match[1] ?? "";
    if (!VISUALIZATION_KIND_RE.test(attrs)) continue;
    const srcMatch = VISUALIZATION_SRC_RE.exec(attrs);
    if (srcMatch?.[1]) sources.push(srcMatch[1]);
  }
  return sources;
}

function stepExtra(input: {
  bubbleIds: string[];
  precededByTool?: boolean | undefined;
  selection?: string | undefined;
  selectionAgent?: string | undefined;
  thinkingDurationMs?: number | undefined;
  turnDurationMs?: number | undefined;
  visualizations?: string[] | undefined;
}): JsonObject | undefined {
  const atifTools: AtifToolsStepExtra = {};
  if (input.selection) atifTools.selection = input.selection;
  if (input.precededByTool !== undefined) atifTools.preceded_by_tool = input.precededByTool;
  if (input.visualizations && input.visualizations.length > 0) atifTools.visualizations = input.visualizations;

  const cursor: CursorStepExtra = {};
  if (input.bubbleIds.length > 0) cursor.bubble_ids = input.bubbleIds;
  if (input.selectionAgent) cursor.selection_agent = input.selectionAgent;
  if (input.thinkingDurationMs !== undefined) cursor.thinking_duration_ms = input.thinkingDurationMs;
  if (input.turnDurationMs !== undefined) cursor.turn_duration_ms = input.turnDurationMs;

  const extra: JsonObject = {};
  if (Object.keys(atifTools).length > 0) extra["atif_tools"] = toJsonObject(atifTools);
  if (Object.keys(cursor).length > 0) extra["cursor"] = toJsonObject(cursor);
  return Object.keys(extra).length > 0 ? extra : undefined;
}

function attachSubagentRefs(node: SessionNode): void {
  for (const child of node.children) {
    if (child.record.toolCallId) addRef(node.steps, child.record.toolCallId, child.record.composerId);
    attachSubagentRefs(child);
  }
}

function addRef(steps: Step[], toolCallId: string, trajectoryId: string): void {
  for (const step of steps) {
    const call = step.tool_calls?.find((candidate) => idsMatch(candidate.tool_call_id, toolCallId));
    if (!call) continue;
    const result = step.observation?.results.find((candidate) => candidate.source_call_id === call.tool_call_id);
    if (!result) continue;
    const refs = result.subagent_trajectory_ref ?? [];
    if (!refs.some((ref) => ref.trajectory_id === trajectoryId)) {
      result.subagent_trajectory_ref = [...refs, { trajectory_id: trajectoryId }];
    }
    return;
  }
}

/**
 * True when the two ids share a newline-separated token.
 * Cursor sometimes stores a tool call id and a second token on one broken line.
 */
function idsMatch(stored: string, childId: string): boolean {
  const parts = (value: string): string[] =>
    value
      .split("\n")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  const left = parts(stored);
  const right = parts(childId);
  return left.some((part) => right.includes(part));
}

function toTrajectory(node: SessionNode, rootId: string, cursorVersion: string, isDocumentRoot: boolean): Trajectory {
  const descendants = flatten(node, rootId, cursorVersion);
  const atifTools: AtifToolsTrajectoryExtra = {
    deeplink: `cursor://anysphere.cursor-deeplink/agent?id=${node.record.composerId}`,
  };
  if (node.record.title) atifTools.title = node.record.title;
  if (node.record.workspace) atifTools.workspace = node.record.workspace;
  if (node.record.parentComposerId) atifTools.parent_trajectory_id = node.record.parentComposerId;

  const cursor: CursorTrajectoryExtra = {
    is_archived: node.record.isArchived,
    subagent_type: isDocumentRoot && !node.record.isSubagent ? null : node.record.subagentType,
  };
  if (node.record.createdAt !== undefined) cursor.created_at = new Date(node.record.createdAt).toISOString();
  if (node.record.updatedAt !== undefined) cursor.updated_at = new Date(node.record.updatedAt).toISOString();

  const trajectory: Trajectory = {
    schema_version: "ATIF-v1.8",
    session_id: rootId,
    trajectory_id: node.record.composerId,
    agent: {
      name: "cursor",
      version: cursorVersion,
      ...(node.modelName ? { model_name: node.modelName } : {}),
    },
    steps: node.steps,
    extra: {
      atif_tools: toJsonObject(atifTools),
      cursor: toJsonObject(cursor),
    },
  };
  if (isDocumentRoot && descendants.length > 0) trajectory.subagent_trajectories = descendants;
  return trajectory;
}

function flatten(node: SessionNode, rootId: string, cursorVersion: string): Trajectory[] {
  const children = [...node.children].sort(byNodeCreated);
  const out: Trajectory[] = [];
  for (const child of children) {
    out.push(toTrajectory(child, rootId, cursorVersion, false));
    out.push(...flatten(child, rootId, cursorVersion));
  }
  return out;
}

function toTreeNode(node: SessionNode): TreeNode {
  const tree: TreeNode = {
    composerId: node.record.composerId,
    subagentType: node.record.isSubagent ? node.record.subagentType : null,
    turnCount: node.steps.length,
    children: [...node.children].sort(byNodeCreated).map(toTreeNode),
  };
  if (node.record.title) tree.title = node.record.title;
  return tree;
}

function toSummary(record: ComposerRecord): SessionSummary {
  const summary: SessionSummary = {
    composerId: record.composerId,
    isArchived: record.isArchived,
    isSubagent: record.isSubagent,
    subagentType: record.subagentType,
  };
  if (record.title) summary.title = record.title;
  if (record.workspace) summary.workspace = record.workspace;
  if (record.createdAt !== undefined) summary.createdAt = new Date(record.createdAt).toISOString();
  if (record.updatedAt !== undefined) summary.updatedAt = new Date(record.updatedAt).toISOString();
  if (record.parentComposerId) summary.parentComposerId = record.parentComposerId;
  return summary;
}

function groupChildren(index: Map<string, ComposerRecord>): Map<string, ComposerRecord[]> {
  const grouped = new Map<string, ComposerRecord[]>();
  for (const record of index.values()) {
    if (!record.parentComposerId) continue;
    const list = grouped.get(record.parentComposerId) ?? [];
    list.push(record);
    grouped.set(record.parentComposerId, list);
  }
  return grouped;
}

function emptyPending(): Pending {
  return { reasoning: [], toolCalls: [], observations: [], bubbleIds: [] };
}

function pushId(pending: Pending, id: string): void {
  if (!pending.bubbleIds.includes(id)) pending.bubbleIds.push(id);
}

function mostFrequent(counts: Map<string, number>): string | undefined {
  let best: string | undefined;
  let seen = 0;
  for (const [name, count] of counts) {
    if (count > seen) {
      best = name;
      seen = count;
    }
  }
  return best;
}

function modelConfigName(composerData: Record<string, unknown> | undefined): string | undefined {
  const config = composerData && isPlainObject(composerData["modelConfig"]) ? composerData["modelConfig"] : undefined;
  return typeof config?.["modelName"] === "string" && config["modelName"].length > 0 ? config["modelName"] : undefined;
}

function byRecency(a: ComposerRecord, b: ComposerRecord): number {
  return (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0);
}

function byCreated(a: ComposerRecord, b: ComposerRecord): number {
  return (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.composerId.localeCompare(b.composerId);
}

function byNodeCreated(a: SessionNode, b: SessionNode): number {
  return byCreated(a.record, b.record);
}

function asJsonObject(value: unknown): Record<string, unknown> | undefined {
  if (isPlainObject(value)) return value;
  if (typeof value !== "string") return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return isPlainObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function toJsonObject(value: object): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}
