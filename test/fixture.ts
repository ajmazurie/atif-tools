import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const ROOT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
export const CHILD_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
export const EXPLORE_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";
export const GRANDCHILD_ID = "dddddddd-dddd-dddd-dddd-dddddddddddd";

export function writeDb(setup: (db: DatabaseSync) => void, tables: "headers" | "kv" = "headers"): string {
  const path = join(mkdtempSync(join(tmpdir(), "atif-")), "state.vscdb");
  const db = new DatabaseSync(path);
  if (tables === "headers") {
    db.exec(`
      CREATE TABLE composerHeaders (
        composerId TEXT PRIMARY KEY,
        workspaceId TEXT,
        createdAt INTEGER,
        lastUpdatedAt INTEGER,
        isArchived INTEGER,
        isSubagent INTEGER,
        subagentTypeName TEXT,
        value TEXT
      );
      CREATE TABLE cursorDiskKV (key TEXT, value TEXT);
    `);
  } else {
    db.exec("CREATE TABLE cursorDiskKV (key TEXT, value TEXT)");
  }
  setup(db);
  db.close();
  return path;
}

export function insertHeader(
  db: DatabaseSync,
  input: {
    id: string;
    createdAt: number;
    updatedAt?: number;
    archived?: boolean;
    subagent?: boolean;
    subagentType?: string | null;
    title?: string;
    workspace?: string;
    parentId?: string;
    toolCallId?: string;
  },
): void {
  const value: Record<string, unknown> = { name: input.title ?? "" };
  if (input.workspace) value["workspaceIdentifier"] = { uri: { fsPath: input.workspace } };
  if (input.parentId || input.subagentType || input.toolCallId) {
    value["subagentInfo"] = {
      ...(input.parentId ? { parentComposerId: input.parentId } : {}),
      ...(input.subagentType ? { subagentTypeName: input.subagentType } : {}),
      ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
    };
  }
  db.prepare(
    `INSERT INTO composerHeaders
      (composerId, workspaceId, createdAt, lastUpdatedAt, isArchived, isSubagent, subagentTypeName, value)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    null,
    input.createdAt,
    input.updatedAt ?? input.createdAt,
    input.archived ? 1 : 0,
    input.subagent ? 1 : 0,
    input.subagentType ?? null,
    JSON.stringify(value),
  );
}

export function insertKv(db: DatabaseSync, key: string, value: unknown): void {
  db.prepare("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run(key, JSON.stringify(value));
}

export function glassDb(): string {
  return writeDb((db) => {
    insertHeader(db, {
      id: ROOT_ID,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_005_000,
      title: "Glass root",
      workspace: "/work/alpha",
    });
    insertHeader(db, {
      id: CHILD_ID,
      createdAt: 1_700_000_001_000,
      subagent: true,
      subagentType: "side-chat",
      title: "Side chat",
      parentId: ROOT_ID,
      toolCallId: "call-1\nfc_extra",
      workspace: "/work/alpha",
    });
    insertHeader(db, {
      id: GRANDCHILD_ID,
      createdAt: 1_700_000_001_500,
      subagent: true,
      subagentType: "side-chat",
      title: "Nested side chat",
      parentId: CHILD_ID,
      workspace: "/work/alpha",
    });
    insertHeader(db, {
      id: EXPLORE_ID,
      createdAt: 1_700_000_002_000,
      subagent: true,
      subagentType: "explore",
      title: "Explore",
      parentId: ROOT_ID,
      workspace: "/work/alpha",
    });
    insertHeader(db, {
      id: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
      createdAt: 1_600_000_000_000,
      updatedAt: 1_800_000_000_000,
      archived: true,
      title: "Archived",
      workspace: "/work/beta",
    });

    insertKv(db, `composerData:${ROOT_ID}`, {
      fullConversationHeadersOnly: [],
      modelConfig: { modelName: "fallback-model" },
    });
    insertKv(db, `bubbleId:${ROOT_ID}:user-1`, {
      type: 1,
      bubbleId: "user-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      text: "<system_reminder>\nsecret\n</system_reminder>\nHello",
      modelInfo: { modelName: "model-a" },
    });
    insertKv(db, `bubbleId:${ROOT_ID}:user-1/s:0`, {
      type: 2,
      capabilityType: 30,
      bubbleId: "user-1/s:0",
      createdAt: "2026-01-01T00:00:01.000Z",
      text: "",
      thinking: { text: "Let me think" },
      thinkingDurationMs: 15,
    });
    insertKv(db, `bubbleId:${ROOT_ID}:user-1/t:call-1`, {
      type: 2,
      capabilityType: 15,
      bubbleId: "user-1/t:call-1",
      createdAt: "2026-01-01T00:00:02.000Z",
      text: "",
      toolFormerData: {
        name: "read_file",
        toolCallId: "call-1",
        status: "completed",
        rawArgs: JSON.stringify({ name: "read_file", args: { path: "a" }, toolCallId: "call-1" }),
        params: "not json",
        result: "file contents",
      },
    });
    insertKv(db, `bubbleId:${ROOT_ID}:user-1/t:call-bad`, {
      type: 2,
      capabilityType: 15,
      bubbleId: "user-1/t:call-bad",
      createdAt: "2026-01-01T00:00:02.500Z",
      text: "",
      toolFormerData: {
        name: "broken",
        toolCallId: "call-bad",
        status: "error",
        params: "{{{",
        result: "nope",
      },
    });
    insertKv(db, `bubbleId:${ROOT_ID}:user-1/s:1`, {
      type: 2,
      bubbleId: "user-1/s:1",
      createdAt: "2026-01-01T00:00:03.000Z",
      text: "Done",
      turnDurationMs: 40,
    });
    insertKv(db, `bubbleId:${ROOT_ID}:draft-placeholder`, {
      type: 2,
      capabilityType: 22,
      bubbleId: "draft-placeholder",
      createdAt: "2026-01-01T00:00:04.000Z",
      text: "",
    });

    const childPrompt = [
      "```chat_selection",
      "agent_id: AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA",
      "selected_text:",
      "Hello",
      "```",
      "Please elaborate",
    ].join("\n");
    insertKv(db, `composerData:${CHILD_ID}`, {
      fullConversationHeadersOnly: [],
      modelConfig: { modelName: "model-a" },
    });
    insertKv(db, `bubbleId:${CHILD_ID}:child-user`, {
      type: 1,
      createdAt: "2026-01-01T00:01:00.000Z",
      text: childPrompt,
    });
    insertKv(db, `bubbleId:${CHILD_ID}:child-agent`, {
      type: 2,
      createdAt: "2026-01-01T00:01:01.000Z",
      text: "Child answer",
    });

    insertKv(db, `composerData:${GRANDCHILD_ID}`, { fullConversationHeadersOnly: [] });
    insertKv(db, `bubbleId:${GRANDCHILD_ID}:grand-user`, {
      type: 1,
      createdAt: "2026-01-01T00:02:00.000Z",
      text: "Deeper",
    });
    insertKv(db, `bubbleId:${GRANDCHILD_ID}:grand-agent`, {
      type: 2,
      createdAt: "2026-01-01T00:02:01.000Z",
      text: "Deep answer",
    });

    insertKv(db, `composerData:${EXPLORE_ID}`, { fullConversationHeadersOnly: [] });
    insertKv(db, `bubbleId:${EXPLORE_ID}:explore-user`, {
      type: 1,
      createdAt: "2026-01-01T00:03:00.000Z",
      text: "Look around",
    });
    insertKv(db, `bubbleId:${EXPLORE_ID}:explore-agent`, {
      type: 2,
      createdAt: "2026-01-01T00:03:01.000Z",
      text: "Found it",
    });
  });
}
