import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { isPlainObject } from "../../../commons/atif/validate.js";
import { ToolError } from "../../../commons/errors.js";

/**
 * One composer. `subagentInfo` on the stored JSON marks a subagent even if the header flag is clear,
 * and it supplies the parent composer and tool call id.
 */
export interface ComposerRecord {
  composerId: string;
  createdAt?: number;
  updatedAt?: number;
  isArchived: boolean;
  isSubagent: boolean;
  subagentType: string | null;
  title?: string;
  workspace?: string;
  parentComposerId?: string;
  toolCallId?: string;
}

/** One `bubbleId` row. Type 1 is a user bubble. Type 2 is an agent bubble. */
export interface BubbleRecord {
  bubbleId: string;
  type?: number;
  capabilityType?: number;
  text: string;
  createdAt?: string;
  thinkingText?: string;
  thinkingDurationMs?: number;
  turnDurationMs?: number;
  modelName?: string;
  tool?: ToolFormerData;
}

export interface ToolFormerData {
  toolCallId?: string;
  name?: string;
  params?: unknown;
  rawArgs?: unknown;
  status?: string;
  result?: unknown;
}

export function defaultDbPath(): string {
  if (process.platform === "win32") {
    const appData = process.env["APPDATA"] ?? join(homedir(), "AppData", "Roaming");
    return join(appData, "Cursor", "User", "globalStorage", "state.vscdb");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "Cursor", "User", "globalStorage", "state.vscdb");
  }
  const configHome = process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config");
  return join(configHome, "Cursor", "User", "globalStorage", "state.vscdb");
}

export function openReadOnly(dbPath: string): DatabaseSync {
  if (!existsSync(dbPath)) {
    throw new ToolError(2, `database not found: ${dbPath}`);
  }
  try {
    return new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ToolError(2, `database is unreadable: ${dbPath} (${detail})`);
  }
}

/**
 * Prefer `composerHeaders`. Scan `composerData:*` only when that table is
 * missing or does not contain `targetId`.
 */
export function loadComposerIndex(db: DatabaseSync, targetId?: string): Map<string, ComposerRecord> {
  if (tableExists(db, "composerHeaders")) {
    const fromHeaders = readComposerHeaders(db);
    if (targetId === undefined || fromHeaders.has(targetId)) return fromHeaders;
  }
  return readComposerDataIndex(db);
}

export function loadComposerData(db: DatabaseSync, composerId: string): Record<string, unknown> | undefined {
  const row = db.prepare("SELECT value FROM cursorDiskKV WHERE key = ?").get(`composerData:${composerId}`) as
    | { value?: unknown }
    | undefined;
  const parsed = decodeJson(row?.value);
  return isPlainObject(parsed) ? parsed : undefined;
}

export function loadBubbles(db: DatabaseSync, composerId: string): BubbleRecord[] {
  const rows = db.prepare("SELECT key, value FROM cursorDiskKV WHERE key >= ? AND key < ?").all(
    `bubbleId:${composerId}:`,
    `bubbleId:${composerId};`,
  ) as Array<{ key?: unknown; value?: unknown }>;
  const prefix = `bubbleId:${composerId}:`;
  const bubbles: BubbleRecord[] = [];
  for (const row of rows) {
    if (typeof row.key !== "string" || !row.key.startsWith(prefix)) continue;
    const parsed = decodeJson(row.value);
    if (!isPlainObject(parsed)) continue;
    bubbles.push(toBubble(row.key.slice(prefix.length), parsed));
  }
  return bubbles;
}

function readComposerHeaders(db: DatabaseSync): Map<string, ComposerRecord> {
  const rows = db
    .prepare(
      `SELECT composerId, createdAt, lastUpdatedAt, isArchived, isSubagent, subagentTypeName, value
       FROM composerHeaders
       ORDER BY lastUpdatedAt DESC`,
    )
    .all() as Array<Record<string, unknown>>;
  const index = new Map<string, ComposerRecord>();
  for (const row of rows) {
    if (typeof row["composerId"] !== "string" || row["composerId"].length === 0) continue;
    const id = row["composerId"].toLowerCase();
    const value = decodeJson(row["value"]);
    const record = recordFromParts({
      composerId: id,
      createdAt: asEpoch(row["createdAt"]),
      updatedAt: asEpoch(row["lastUpdatedAt"]),
      isArchived: row["isArchived"] === 1,
      isSubagent: row["isSubagent"] === 1,
      subagentType: typeof row["subagentTypeName"] === "string" ? row["subagentTypeName"] : null,
      value: isPlainObject(value) ? value : {},
    });
    index.set(id, record);
  }
  return index;
}

function readComposerDataIndex(db: DatabaseSync): Map<string, ComposerRecord> {
  const rows = db
    .prepare("SELECT key, value FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;'")
    .all() as Array<{ key?: unknown; value?: unknown }>;
  const index = new Map<string, ComposerRecord>();
  for (const row of rows) {
    const parsed = decodeJson(row.value);
    if (!isPlainObject(parsed)) continue;
    const keyId = typeof row.key === "string" ? row.key.slice("composerData:".length).toLowerCase() : "";
    const id = (typeof parsed["composerId"] === "string" ? parsed["composerId"] : keyId).toLowerCase();
    if (!id) continue;
    const createdAt = asEpoch(parsed["createdAt"]);
    const record = recordFromParts({
      composerId: id,
      ...(createdAt !== undefined ? { createdAt, updatedAt: createdAt } : {}),
      isArchived: false,
      isSubagent: isPlainObject(parsed["subagentInfo"]),
      subagentType: null,
      value: parsed,
    });
    index.set(id, record);
  }
  return index;
}

function recordFromParts(input: {
  composerId: string;
  createdAt?: number | undefined;
  updatedAt?: number | undefined;
  isArchived: boolean;
  isSubagent: boolean;
  subagentType: string | null;
  value: Record<string, unknown>;
}): ComposerRecord {
  const info = isPlainObject(input.value["subagentInfo"]) ? input.value["subagentInfo"] : undefined;
  const name = typeof input.value["name"] === "string" ? input.value["name"].trim() : "";
  const workspace = workspacePath(input.value["workspaceIdentifier"]);
  const parent = typeof info?.["parentComposerId"] === "string" ? info["parentComposerId"].toLowerCase() : undefined;
  const toolCallId = typeof info?.["toolCallId"] === "string" ? info["toolCallId"] : undefined;
  const infoType = typeof info?.["subagentTypeName"] === "string" ? info["subagentTypeName"] : null;
  const record: ComposerRecord = {
    composerId: input.composerId,
    isArchived: input.isArchived,
    isSubagent: input.isSubagent || info !== undefined,
    subagentType: input.subagentType ?? infoType,
  };
  if (input.createdAt !== undefined) record.createdAt = input.createdAt;
  if (input.updatedAt !== undefined) record.updatedAt = input.updatedAt;
  if (name) record.title = name;
  if (workspace) record.workspace = workspace;
  if (parent) record.parentComposerId = parent;
  if (toolCallId) record.toolCallId = toolCallId;
  return record;
}

function toBubble(bubbleId: string, value: Record<string, unknown>): BubbleRecord {
  const thinking = isPlainObject(value["thinking"]) ? value["thinking"] : undefined;
  const thinkingText = typeof thinking?.["text"] === "string" ? thinking["text"] : undefined;
  const tool = isPlainObject(value["toolFormerData"]) ? toTool(value["toolFormerData"]) : undefined;
  const modelInfo = isPlainObject(value["modelInfo"]) ? value["modelInfo"] : undefined;
  const bubble: BubbleRecord = {
    bubbleId,
    text: typeof value["text"] === "string" ? value["text"] : "",
  };
  if (typeof value["type"] === "number") bubble.type = value["type"];
  if (typeof value["capabilityType"] === "number") bubble.capabilityType = value["capabilityType"];
  const createdAt = asTimestamp(value["createdAt"]);
  if (createdAt) bubble.createdAt = createdAt;
  if (thinkingText !== undefined) bubble.thinkingText = thinkingText;
  if (typeof value["thinkingDurationMs"] === "number") bubble.thinkingDurationMs = value["thinkingDurationMs"];
  if (typeof value["turnDurationMs"] === "number") bubble.turnDurationMs = value["turnDurationMs"];
  if (typeof modelInfo?.["modelName"] === "string" && modelInfo["modelName"].length > 0) {
    bubble.modelName = modelInfo["modelName"];
  }
  if (tool) bubble.tool = tool;
  return bubble;
}

function toTool(value: Record<string, unknown>): ToolFormerData {
  const tool: ToolFormerData = {};
  if (typeof value["toolCallId"] === "string") tool.toolCallId = value["toolCallId"];
  if (typeof value["name"] === "string") tool.name = value["name"];
  if ("params" in value) tool.params = value["params"];
  if ("rawArgs" in value) tool.rawArgs = value["rawArgs"];
  if (typeof value["status"] === "string") tool.status = value["status"];
  if ("result" in value) tool.result = value["result"];
  return tool;
}

function workspacePath(value: unknown): string | undefined {
  if (!isPlainObject(value)) return undefined;
  const uri = isPlainObject(value["uri"]) ? value["uri"] : undefined;
  return typeof uri?.["fsPath"] === "string" && uri["fsPath"].length > 0 ? uri["fsPath"] : undefined;
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
    | { present?: unknown }
    | undefined;
  return row !== undefined;
}

function decodeJson(value: unknown): unknown {
  if (typeof value === "string") return parseJson(value);
  if (value instanceof Uint8Array) return parseJson(Buffer.from(value).toString("utf8"));
  return undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function asEpoch(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asTimestamp(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  return undefined;
}

/**
 * Bubble ids from `fullConversationHeadersOnly`. Entries are bare strings or objects with `bubbleId`.
 * Returns undefined when the field is missing or yields no ids, so the caller orders bubbles by time.
 */
export function headerBubbleOrder(composerData: Record<string, unknown> | undefined): string[] | undefined {
  const list = composerData?.["fullConversationHeadersOnly"];
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const ids: string[] = [];
  for (const item of list) {
    if (typeof item === "string" && item.length > 0) ids.push(item);
    else if (isPlainObject(item) && typeof item["bubbleId"] === "string" && item["bubbleId"].length > 0) {
      ids.push(item["bubbleId"]);
    }
  }
  return ids.length > 0 ? ids : undefined;
}
