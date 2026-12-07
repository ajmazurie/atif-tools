import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { validateTrajectory } from "../src/commons/atif/validate.js";
import type { JsonObject, Trajectory } from "../src/commons/atif/types.js";
import { isDirectRun, type Io } from "../src/commons/io.js";
import { inspectTrajectory } from "../src/tools/atif-to-canvas/canvas/inspect.js";
import { cardIdForSession } from "../src/tools/atif-to-canvas/canvas/layout.js";
import { trajectoryToCanvas } from "../src/tools/atif-to-canvas/canvas/render.js";
import { validateCanvas, type CanvasOptions } from "../src/tools/atif-to-canvas/canvas/types.js";
import { main as canvasMain } from "../src/tools/atif-to-canvas/atif-to-canvas.js";
import { main as cursorMain } from "../src/tools/cursor-to-atif/cursor-to-atif.js";
import { openReadOnly } from "../src/tools/cursor-to-atif/cursor/db.js";
import { exportTrajectory, listSessions, type ExportOptions } from "../src/tools/cursor-to-atif/cursor/extract.js";
import { CHILD_ID, EXPLORE_ID, GRANDCHILD_ID, ROOT_ID, glassDb, insertHeader, insertKv, writeDb } from "./fixture.js";

const OPTIONS: ExportOptions = {
  includeTools: true,
  includeThinking: true,
  includeSubagents: false,
  includeChildren: true,
  cursorVersion: "9.9.9",
};

const CANVAS: CanvasOptions = {
  width: 740,
  gap: 120,
  depthStep: 260,
  height: 480,
  color: "#cccccc",
  userStyle: "callout",
  timeZone: "UTC",
  includeTools: false,
  includeThinking: false,
  branches: true,
  deeplinks: true,
};

function extraBag(value: JsonObject | undefined, key: string): Record<string, unknown> {
  const bag = value?.[key];
  if (!bag || typeof bag !== "object" || Array.isArray(bag)) return {};
  return bag as Record<string, unknown>;
}

function cursorExtra(value: JsonObject | undefined): Record<string, unknown> {
  return extraBag(value, "cursor");
}

function atifToolsExtra(value: JsonObject | undefined): Record<string, unknown> {
  return extraBag(value, "atif_tools");
}

function minimalTrajectory(overrides: Partial<Trajectory> = {}): Trajectory {
  return {
    schema_version: "ATIF-v1.8",
    session_id: "sess",
    trajectory_id: "traj",
    agent: { name: "cursor", version: "1" },
    steps: [{ step_id: 1, source: "user", message: "Hello" }],
    ...overrides,
  };
}

describe("ATIF validator", () => {
  it("accepts a minimal document and an audio alias", () => {
    expect(validateTrajectory(minimalTrajectory())).toEqual([]);
    const audio = minimalTrajectory({
      steps: [
        {
          step_id: 1,
          source: "user",
          message: [{ type: "audio", source: { media_type: "audio/mp3", path: "clip.mp3", duration_sec: 1.5 } }],
        },
      ],
    });
    expect(validateTrajectory(audio)).toEqual([]);
  });

  it("rejects unknown keys, bad step ids, dangling tool refs, duplicate subagents, and mismatched media", () => {
    expect(validateTrajectory({ ...minimalTrajectory(), nope: true })).toEqual([
      expect.stringContaining("nope: unexpected field"),
    ]);
    expect(validateTrajectory(minimalTrajectory({ steps: [{ step_id: 2, source: "user", message: "Hi" }] }))).toEqual([
      expect.stringContaining("step_id: expected 1"),
    ]);
    expect(
      validateTrajectory(
        minimalTrajectory({
          steps: [
            {
              step_id: 1,
              source: "agent",
              message: "",
              tool_calls: [{ tool_call_id: "call-a", function_name: "read", arguments: {} }],
              observation: { results: [{ source_call_id: "missing" }] },
            },
          ],
        }),
      ),
    ).toEqual([expect.stringContaining("does not match a tool_call_id")]);
    const duplicated = minimalTrajectory({
      subagent_trajectories: [
        minimalTrajectory({ trajectory_id: "same" }),
        minimalTrajectory({ trajectory_id: "same" }),
      ],
    });
    expect(validateTrajectory(duplicated).some((error) => error.includes("duplicate"))).toBe(true);
    expect(
      validateTrajectory(
        minimalTrajectory({
          steps: [
            {
              step_id: 1,
              source: "user",
              message: [{ type: "image", source: { media_type: "audio/wav", path: "clip.wav" } }],
            },
          ],
        }),
      ).some((error) => error.includes("media_type")),
    ).toBe(true);
    expect(
      validateTrajectory(
        minimalTrajectory({
          steps: [
            {
              step_id: 1,
              source: "agent",
              message: "",
              llm_call_count: 0,
              reasoning_content: "hidden",
            },
          ],
        }),
      ).some((error) => error.includes("llm_call_count is 0")),
    ).toBe(true);
  });
});

describe("cursor-to-atif", () => {
  it("folds Glass parts, nests side-chats, and leaves the database unchanged", () => {
    const path = glassDb();
    const before = readFileSync(path);
    const db = openReadOnly(path);
    try {
      const trajectory = exportTrajectory(db, ROOT_ID, OPTIONS);
      expect(validateTrajectory(trajectory)).toEqual([]);
      expect(trajectory.agent).toEqual({ name: "cursor", version: "9.9.9", model_name: "model-a" });
      expect(trajectory.session_id).toBe(ROOT_ID);
      expect(trajectory.steps.map((step) => step.message)).toEqual(["Hello", "Done"]);
      const agent = trajectory.steps[1];
      expect(agent?.reasoning_content).toBe("Let me think");
      expect(agent?.model_name).toBe("model-a");
      expect(agent?.tool_calls?.map((call) => call.function_name)).toEqual(["read_file", "broken"]);
      expect(agent?.tool_calls?.[0]?.arguments).toEqual({ path: "a" });
      expect(agent?.tool_calls?.[1]?.arguments).toEqual({ _raw: "{{{" });
      expect(agent?.tool_calls?.[0]?.extra).toEqual({ cursor: { status: "completed" } });
      expect(agent?.observation?.results[0]?.content).toBe("file contents");
      expect(agent?.observation?.results[0]?.subagent_trajectory_ref).toEqual([{ trajectory_id: CHILD_ID }]);
      expect(atifToolsExtra(agent?.extra)["preceded_by_tool"]).toBe(true);
      expect(cursorExtra(agent?.extra)["thinking_duration_ms"]).toBe(15);
      expect(cursorExtra(agent?.extra)["turn_duration_ms"]).toBe(40);
      expect(atifToolsExtra(trajectory.extra)["title"]).toBe("Glass root");
      expect(atifToolsExtra(trajectory.extra)["workspace"]).toBe("/work/alpha");
      expect(cursorExtra(trajectory.extra)["subagent_type"]).toBeNull();

      const ids = (trajectory.subagent_trajectories ?? []).map((sub) => sub.trajectory_id);
      expect(ids).toEqual([CHILD_ID, GRANDCHILD_ID]);
      const child = trajectory.subagent_trajectories?.[0];
      expect(child?.session_id).toBe(ROOT_ID);
      expect(atifToolsExtra(child?.extra)["parent_trajectory_id"]).toBe(ROOT_ID);
      expect(atifToolsExtra(child?.steps[0]?.extra)["selection"]).toBe("Hello");
      expect(cursorExtra(child?.steps[0]?.extra)["selection_agent"]).toBe(ROOT_ID);
      expect(child?.steps[0]?.message).toBe("Please elaborate");
      expect(atifToolsExtra(trajectory.subagent_trajectories?.[1]?.extra)["parent_trajectory_id"]).toBe(CHILD_ID);

      const withExplore = exportTrajectory(db, ROOT_ID, { ...OPTIONS, includeSubagents: true });
      expect((withExplore.subagent_trajectories ?? []).map((sub) => sub.trajectory_id)).toEqual([
        CHILD_ID,
        GRANDCHILD_ID,
        EXPLORE_ID,
      ]);
      const rootOnly = exportTrajectory(db, ROOT_ID, { ...OPTIONS, includeChildren: false });
      expect(rootOnly.subagent_trajectories).toBeUndefined();

      const listed = listSessions(db, { includeArchived: false, includeSubagents: false, limit: 25 });
      expect(listed.map((row) => row.composerId)).toEqual([ROOT_ID]);
      const archived = listSessions(db, {
        includeArchived: true,
        includeSubagents: false,
        limit: 25,
        workspace: "/work/beta",
      });
      expect(archived.map((row) => row.composerId)).toEqual(["eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"]);
    } finally {
      db.close();
    }
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it("drops unreferenced legacy drafts and keeps header order", () => {
    const path = writeDb((db) => {
      insertHeader(db, { id: ROOT_ID, createdAt: 10, title: "Legacy" });
      insertKv(db, `composerData:${ROOT_ID}`, {
        fullConversationHeadersOnly: [{ bubbleId: "u1" }, { bubbleId: "u2" }],
      });
      insertKv(db, `bubbleId:${ROOT_ID}:u2`, { type: 2, createdAt: "2026-01-01T00:00:02.000Z", text: "Answer" });
      insertKv(db, `bubbleId:${ROOT_ID}:u3`, { type: 1, createdAt: "2026-01-01T00:00:03.000Z", text: "DRAFT" });
      insertKv(db, `bubbleId:${ROOT_ID}:u1`, { type: 1, createdAt: "2026-01-01T00:00:01.000Z", text: "Keep me" });
    });
    const db = openReadOnly(path);
    try {
      const trajectory = exportTrajectory(db, `session ${ROOT_ID}`, OPTIONS);
      expect(trajectory.steps.map((step) => step.message)).toEqual(["Keep me", "Answer"]);
    } finally {
      db.close();
    }
  });

  it("stops on a parent cycle and reads composerData when headers are absent", () => {
    const cyclic = writeDb((db) => {
      insertHeader(db, { id: ROOT_ID, createdAt: 1, title: "A", parentId: CHILD_ID });
      insertHeader(db, {
        id: CHILD_ID,
        createdAt: 2,
        title: "B",
        parentId: ROOT_ID,
        subagent: true,
        subagentType: "side-chat",
      });
      insertKv(db, `bubbleId:${ROOT_ID}:u`, { type: 1, createdAt: "2026-01-01T00:00:00.000Z", text: "From A" });
      insertKv(db, `bubbleId:${CHILD_ID}:u`, { type: 1, createdAt: "2026-01-01T00:00:01.000Z", text: "From B" });
    });
    const db = openReadOnly(cyclic);
    try {
      const trajectory = exportTrajectory(db, ROOT_ID, OPTIONS);
      expect((trajectory.subagent_trajectories ?? []).map((sub) => sub.trajectory_id)).toEqual([CHILD_ID]);
    } finally {
      db.close();
    }

    const kvOnly = writeDb((database) => {
      insertKv(database, `composerData:${ROOT_ID}`, {
        composerId: ROOT_ID,
        name: "From KV",
        createdAt: 1_700_000_000_000,
        workspaceIdentifier: { uri: { fsPath: "/work/kv" } },
        fullConversationHeadersOnly: [],
      });
      insertKv(database, `bubbleId:${ROOT_ID}:u`, {
        type: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        text: "KV hello",
      });
    }, "kv");
    const kvDb = openReadOnly(kvOnly);
    try {
      const trajectory = exportTrajectory(kvDb, ROOT_ID, OPTIONS);
      expect(trajectory.steps[0]?.message).toBe("KV hello");
      expect(atifToolsExtra(trajectory.extra)["title"]).toBe("From KV");
      expect(atifToolsExtra(trajectory.extra)["workspace"]).toBe("/work/kv");
    } finally {
      kvDb.close();
    }
  });

  it("resets preceded_by_tool across user turns, ignores tool-bubble text, and extracts visualization tags", () => {
    const path = writeDb((db) => {
      insertHeader(db, { id: ROOT_ID, createdAt: 1, title: "Edge cases" });
      insertKv(db, `composerData:${ROOT_ID}`, { fullConversationHeadersOnly: [] });
      insertKv(db, `bubbleId:${ROOT_ID}:b1`, { type: 1, createdAt: "2026-01-01T00:00:01.000Z", text: "First turn" });
      insertKv(db, `bubbleId:${ROOT_ID}:b2`, {
        type: 2,
        createdAt: "2026-01-01T00:00:02.000Z",
        text: "Should not be emitted as visible text",
        toolFormerData: { name: "read_file", toolCallId: "t1", params: { path: "x" }, result: "ok" },
      });
      insertKv(db, `bubbleId:${ROOT_ID}:b3`, { type: 1, createdAt: "2026-01-01T00:00:03.000Z", text: "Second turn" });
      insertKv(db, `bubbleId:${ROOT_ID}:b4`, {
        type: 2,
        createdAt: "2026-01-01T00:00:04.000Z",
        text: 'See <cursor-content kind="visualization" src="flow.html"></cursor-content> and <cursor-content src="chart.html" kind="visualization">',
      });
      insertKv(db, `bubbleId:${ROOT_ID}:b5`, {
        type: 2,
        createdAt: "2026-01-01T00:00:05.000Z",
        text: "Unprompted follow-up",
      });
    });
    const db = openReadOnly(path);
    try {
      const trajectory = exportTrajectory(db, ROOT_ID, OPTIONS);
      expect(validateTrajectory(trajectory)).toEqual([]);
      expect(trajectory.steps.map((step) => [step.source, step.message])).toEqual([
        ["user", "First turn"],
        ["agent", ""],
        ["user", "Second turn"],
        [
          "agent",
          'See <cursor-content kind="visualization" src="flow.html"></cursor-content> and <cursor-content src="chart.html" kind="visualization">',
        ],
        ["agent", "Unprompted follow-up"],
      ]);
      expect(atifToolsExtra(trajectory.steps[3]?.extra)["preceded_by_tool"]).toBe(false);
      expect(atifToolsExtra(trajectory.steps[3]?.extra)["visualizations"]).toEqual(["flow.html", "chart.html"]);
      expect(atifToolsExtra(trajectory.steps[4]?.extra)["preceded_by_tool"]).toBe(false);
    } finally {
      db.close();
    }
  });

  it("preserves preceded_by_tool across multi-step turns, cleans CRLF system tags, and falls back to modelConfig", () => {
    const path = writeDb((db) => {
      insertHeader(db, { id: ROOT_ID, createdAt: 1, title: "Multi-step" });
      insertKv(db, `composerData:${ROOT_ID}`, {
        fullConversationHeadersOnly: [],
        modelConfig: { modelName: "config-model" },
      });
      const messyPrompt = [
        "<timestamp>Mon Dec 7</timestamp>",
        "<attached_files>file.ts</attached_files>",
        "```chat_selection",
        `agent_id: ${ROOT_ID.toUpperCase()}`,
        "selected_text:",
        "Quoted snippet",
        "```",
        "<user_info>info</user_info>",
        "<git_status>clean</git_status>",
        "Main question",
        "<open_and_recently_viewed_files>a.ts</open_and_recently_viewed_files>",
      ].join("\r\n");
      insertKv(db, `bubbleId:${ROOT_ID}:u1`, { type: 1, createdAt: "2026-01-01T00:00:01.000Z", text: messyPrompt });
      insertKv(db, `bubbleId:${ROOT_ID}:a1`, {
        type: 2,
        createdAt: "2026-01-01T00:00:02.000Z",
        text: "Checking the file...",
      });
      insertKv(db, `bubbleId:${ROOT_ID}:a2`, {
        type: 2,
        capabilityType: 30,
        createdAt: "2026-01-01T00:00:03.000Z",
        text: "",
        thinking: { text: "Need to inspect" },
      });
      insertKv(db, `bubbleId:${ROOT_ID}:a3`, {
        type: 2,
        createdAt: "2026-01-01T00:00:04.000Z",
        text: "",
        toolFormerData: { name: "read_file", toolCallId: "t1", params: { path: "a.ts" }, result: "contents" },
      });
      insertKv(db, `bubbleId:${ROOT_ID}:a4`, {
        type: 2,
        createdAt: "2026-01-01T00:00:05.000Z",
        text: "Here is what I found.",
      });
      insertKv(db, `bubbleId:${ROOT_ID}:a5`, {
        type: 2,
        createdAt: "2026-01-01T00:00:06.000Z",
        text: "Actually let me clarify.",
      });
      const selectionOnlyPrompt = [
        "<side_chat_boundary>b</side_chat_boundary>",
        "```chat_selection",
        `agent_id: ${ROOT_ID}`,
        "selected_text:",
        "Here is what I found.",
        "```",
        "<system_notification>done</system_notification>",
      ].join("\n");
      insertKv(db, `bubbleId:${ROOT_ID}:u2`, {
        type: 1,
        createdAt: "2026-01-01T00:00:07.000Z",
        text: selectionOnlyPrompt,
      });
    });

    const db = openReadOnly(path);
    try {
      const full = exportTrajectory(db, ROOT_ID, OPTIONS);
      expect(validateTrajectory(full)).toEqual([]);
      expect(full.agent.model_name).toBe("config-model");
      expect(full.steps[0]?.message).toBe("Main question");
      expect(atifToolsExtra(full.steps[0]?.extra)["selection"]).toBe("Quoted snippet");
      expect(full.steps[4]?.source).toBe("user");
      expect(full.steps[4]?.message).toBe("");
      expect(atifToolsExtra(full.steps[4]?.extra)["selection"]).toBe("Here is what I found.");
      expect(
        [full.steps[1], full.steps[2], full.steps[3]].map((s) => atifToolsExtra(s?.extra)["preceded_by_tool"]),
      ).toEqual([false, true, false]);

      const stripped = exportTrajectory(db, ROOT_ID, { ...OPTIONS, includeTools: false, includeThinking: false });
      expect(validateTrajectory(stripped)).toEqual([]);
      expect(
        [stripped.steps[1], stripped.steps[2], stripped.steps[3]].map(
          (s) => atifToolsExtra(s?.extra)["preceded_by_tool"],
        ),
      ).toEqual([false, true, false]);
      expect(stripped.steps.every((s) => s.tool_calls === undefined && s.reasoning_content === undefined)).toBe(true);
    } finally {
      db.close();
    }
  });

  it("handles BLOB KV rows, composerHeaders fallback, bare header ids, epoch timestamps, and malformed dates", () => {
    const path = writeDb((db) => {
      insertHeader(db, { id: CHILD_ID, createdAt: 1, title: "Other composer" });
      db.prepare("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run(
        `composerData:${ROOT_ID}`,
        Buffer.from(
          JSON.stringify({
            composerId: ROOT_ID,
            name: "Blob root",
            createdAt: 1_700_000_000_000,
            fullConversationHeadersOnly: ["u1", "a1", "a2"],
          }),
        ),
      );
      db.prepare("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run(
        `bubbleId:${ROOT_ID}:u1`,
        Buffer.from(JSON.stringify({ type: 1, createdAt: 1_700_000_000_000, text: "From blob" })),
      );
      db.prepare("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run(
        `bubbleId:${ROOT_ID}:a1`,
        Buffer.from(JSON.stringify({ type: 2, createdAt: "not-a-timestamp", text: "Bad date" })),
      );
      db.prepare("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run(
        `bubbleId:${ROOT_ID}:a2`,
        Buffer.from(JSON.stringify({ type: 2, createdAt: "2026-01-01T00:00:05.000Z", text: "Valid date" })),
      );
      insertKv(db, `bubbleId:${ROOT_ID}:unlisted`, { type: 1, createdAt: "2026-01-01T00:00:06.000Z", text: "Skip" });
    });

    const db = openReadOnly(path);
    try {
      const trajectory = exportTrajectory(db, ROOT_ID, OPTIONS);
      expect(validateTrajectory(trajectory)).toEqual([]);
      expect(atifToolsExtra(trajectory.extra)["title"]).toBe("Blob root");
      expect(trajectory.steps.map((s) => s.message)).toEqual(["From blob", "Bad date", "Valid date"]);
      expect(trajectory.steps[0]?.timestamp).toBe("2023-11-14T22:13:20.000Z");
      expect(trajectory.steps[1]?.timestamp).toBeUndefined();
      expect(trajectory.steps[2]?.timestamp).toBe("2026-01-01T00:00:05.000Z");
    } finally {
      db.close();
    }
  });
});

describe("atif-to-canvas", () => {
  it("lays out a non-Cursor trajectory and an in-session selection branch", () => {
    const foreign: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "sess",
      trajectory_id: "root-traj",
      agent: { name: "claude-code", version: "1.0.0" },
      steps: [
        { step_id: 1, source: "user", message: "Do the thing", timestamp: "2026-01-02T15:04:00.000Z" },
        {
          step_id: 2,
          source: "agent",
          message: "Delegating",
          tool_calls: [{ tool_call_id: "call_1", function_name: "delegate", arguments: {} }],
          observation: {
            results: [{ source_call_id: "call_1", subagent_trajectory_ref: [{ trajectory_id: "child-traj" }] }],
          },
        },
      ],
      subagent_trajectories: [
        {
          schema_version: "ATIF-v1.8",
          session_id: "sess",
          trajectory_id: "child-traj",
          agent: { name: "claude-code", version: "1.0.0" },
          steps: [
            { step_id: 1, source: "user", message: "sub task", timestamp: "2026-01-02T15:05:00.000Z" },
            { step_id: 2, source: "agent", message: "done" },
          ],
        },
      ],
    };
    const canvas = trajectoryToCanvas(foreign, CANVAS);
    expect(validateCanvas(canvas)).toEqual([]);
    expect(canvas.nodes.map((node) => node.id)).toEqual([
      cardIdForSession("root-traj"),
      cardIdForSession("child-traj"),
    ]);
    expect(canvas.nodes.map((node) => [node.x, node.y])).toEqual([
      [0, 0],
      [860, 260],
    ]);
    expect(canvas.edges).toEqual([
      {
        id: canvas.edges[0]?.id,
        fromNode: cardIdForSession("root-traj"),
        fromSide: "top",
        toNode: cardIdForSession("child-traj"),
        toSide: "top",
      },
    ]);
    for (let index = 1; index < canvas.nodes.length; index += 1) {
      const previous = canvas.nodes[index - 1];
      const current = canvas.nodes[index];
      expect(previous && current && previous.x + previous.width < current.x).toBe(true);
    }
    expect(canvas.nodes.every((node) => node.color === "#cccccc" && node.width === 740 && node.height === 480)).toBe(
      true,
    );
    expect(canvas.nodes[0]?.text).toContain("> [!note|center] **User** · Jan 2, 3:04 PM");
    expect(canvas.nodes[0]?.text).toContain("Delegating");
    expect(canvas.nodes[0]?.text).not.toContain("delegate");
    expect(canvas.nodes[0]?.text).not.toMatch(/^## /m);
    expect(canvas.nodes[0]?.text).not.toMatch(/^---$/m);

    const branched = trajectoryToCanvas(
      {
        schema_version: "ATIF-v1.8",
        session_id: "root",
        trajectory_id: "root",
        agent: { name: "cursor", version: "1" },
        extra: { atif_tools: { title: "Root", deeplink: "cursor://anysphere.cursor-deeplink/agent?id=root" } },
        steps: [
          {
            step_id: 1,
            source: "user",
            message: "Alpha paragraph for matching",
            timestamp: "2026-01-01T00:00:00.000Z",
          },
          { step_id: 2, source: "agent", message: "Noted." },
          {
            step_id: 3,
            source: "user",
            message: "Continue",
            timestamp: "2026-01-01T00:05:00.000Z",
            extra: { atif_tools: { selection: "Alpha paragraph" } },
          },
        ],
      },
      CANVAS,
    );
    expect(branched.nodes).toHaveLength(2);
    expect(branched.nodes[1]?.y).toBe(260);
    expect(branched.nodes[1]?.text.startsWith("> Alpha paragraph")).toBe(true);
    expect(branched.nodes[0]?.text.startsWith("[Root](cursor://anysphere.cursor-deeplink/agent?id=root)")).toBe(true);
    const flat = trajectoryToCanvas(branchedInput(), { ...CANVAS, branches: false, deeplinks: false });
    expect(flat.nodes).toHaveLength(1);
    expect(flat.nodes[0]?.text.startsWith("**Root**")).toBe(true);
  });

  it("handles untitled and bracketed deeplinks, prunes empty child cards, and inspects structural warnings", () => {
    const trajectory: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: ROOT_ID,
      trajectory_id: ROOT_ID,
      agent: { name: "cursor", version: "1" },
      extra: {
        atif_tools: {
          title: "[WIP] Root [v2]",
          workspace: "/work/repo",
          deeplink: `cursor://anysphere.cursor-deeplink/agent?id=${ROOT_ID}`,
        },
      },
      steps: [
        { step_id: 1, source: "system", message: "System prompt" },
        {
          step_id: 2,
          source: "user",
          message: "Start",
          timestamp: "2026-01-01T00:00:00.000Z",
          extra: { atif_tools: { selection: "Ignored for first user turn" } },
        },
        {
          step_id: 3,
          source: "agent",
          message: 'First <cursor-content kind="visualization" src="diagram.html">',
          timestamp: "2026-01-01T00:00:01.000Z",
          extra: { atif_tools: { preceded_by_tool: false, visualizations: ["diagram.html"] } },
        },
        {
          step_id: 4,
          source: "agent",
          message: "Restarted reply",
          timestamp: "2026-01-01T00:00:02.000Z",
          extra: { atif_tools: { preceded_by_tool: false } },
        },
        {
          step_id: 5,
          source: "agent",
          message: "After tool reply",
          timestamp: "2026-01-01T00:00:03.000Z",
          extra: { atif_tools: { preceded_by_tool: true } },
        },
      ],
      subagent_trajectories: [
        {
          schema_version: "ATIF-v1.8",
          session_id: ROOT_ID,
          trajectory_id: CHILD_ID,
          agent: { name: "cursor", version: "1" },
          extra: {
            atif_tools: {
              parent_trajectory_id: ROOT_ID,
              deeplink: `cursor://anysphere.cursor-deeplink/agent?id=${CHILD_ID}`,
            },
          },
          steps: [{ step_id: 1, source: "user", message: "Untitled child", timestamp: "2026-01-01T00:01:00.000Z" }],
        },
        {
          schema_version: "ATIF-v1.8",
          session_id: ROOT_ID,
          trajectory_id: EXPLORE_ID,
          agent: { name: "cursor", version: "1" },
          extra: {
            atif_tools: {
              parent_trajectory_id: ROOT_ID,
              title: "Tool only",
              deeplink: `cursor://anysphere.cursor-deeplink/agent?id=${EXPLORE_ID}`,
            },
          },
          steps: [
            {
              step_id: 1,
              source: "agent",
              message: "",
              tool_calls: [{ tool_call_id: "c1", function_name: "read", arguments: {} }],
            },
          ],
        },
      ],
    };

    const canvas = trajectoryToCanvas(trajectory, CANVAS);
    expect(canvas.nodes).toHaveLength(2);
    expect(
      canvas.nodes[0]?.text.startsWith(
        `[\\[WIP\\] Root \\[v2\\]](cursor://anysphere.cursor-deeplink/agent?id=${ROOT_ID})`,
      ),
    ).toBe(true);
    expect(
      canvas.nodes[1]?.text.startsWith(
        `[Session ${CHILD_ID.slice(0, 8)}](cursor://anysphere.cursor-deeplink/agent?id=${CHILD_ID})`,
      ),
    ).toBe(true);

    const withTools = trajectoryToCanvas(trajectory, { ...CANVAS, includeTools: true });
    expect(withTools.nodes).toHaveLength(3);

    const summary = inspectTrajectory(trajectory, CANVAS);
    expect(summary.cardCount).toBe(2);
    expect(summary.edgeCount).toBe(1);
    expect(summary.depths).toEqual({ "0": 1, "1": 1 });
    expect(summary.cards[0]?.stepIds).toEqual([1, 2, 3, 4, 5]);
    expect(summary.cards[0]?.userTurnCount).toBe(1);
    expect(summary.cards[1]?.title).toBe(`Session ${CHILD_ID.slice(0, 8)}`);
    expect(summary.warnings.map((w) => [w.kind, w.stepId, w.src, w.snippet])).toEqual([
      ["embedded_visualization", 3, "diagram.html", "diagram.html"],
      ["consecutive_agent_steps", 4, undefined, "Restarted reply"],
    ]);

    const cliInspect = capture(JSON.stringify(trajectory));
    expect(canvasMain(["-", "--inspect", "--timezone", "UTC"], cliInspect.io)).toBe(0);
    expect(JSON.parse(cliInspect.out())).toEqual(summary);
  });

  it("nests branches of branches, attaches side-chats to the last matching branch, interleaves chronologically, and keeps empty parents of non-empty grandchildren", () => {
    const longBranchText =
      "Branch one unique explanation covering authentication middleware, token refresh windows, and retry policies across distributed edge workers in detail. Trailing tail that differs.";
    const normalizedPrefixSelection =
      "  BRANCH   ONE   UNIQUE   EXPLANATION   COVERING   AUTHENTICATION   MIDDLEWARE,   TOKEN   REFRESH   WINDOWS,   AND   RETRY   POLICIES   ACROSS   DISTRIBUTED   DIFFERENT-AFTER-120";
    const sideEarlyId = "11111111-1111-1111-1111-111111111111";
    const sideLastBranchId = "22222222-2222-2222-2222-222222222222";
    const emptyParentId = "33333333-3333-3333-3333-333333333333";
    const keptGrandchildId = "44444444-4444-4444-4444-444444444444";

    const trajectory: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: ROOT_ID,
      trajectory_id: ROOT_ID,
      agent: { name: "cursor", version: "1" },
      extra: { atif_tools: { title: "Tree Root" } },
      steps: [
        { step_id: 1, source: "user", message: "Start", timestamp: "2026-01-01T00:00:00.000Z" },
        { step_id: 2, source: "agent", message: "Root intro text", timestamp: "2026-01-01T00:01:00.000Z" },
        {
          step_id: 3,
          source: "user",
          message: "Dig into branch 1",
          timestamp: "2026-01-01T00:05:00.000Z",
          extra: { atif_tools: { selection: "Root intro text" } },
        },
        {
          step_id: 4,
          source: "agent",
          message: `Shared phrase alpha.\n${longBranchText}`,
          timestamp: "2026-01-01T00:06:00.000Z",
        },
        {
          step_id: 5,
          source: "user",
          message: "Dig into branch 2",
          timestamp: "2026-01-01T00:07:00.000Z",
          extra: { atif_tools: { selection: normalizedPrefixSelection } },
        },
        {
          step_id: 6,
          source: "agent",
          message: "Shared phrase alpha in branch 2.",
          timestamp: "2026-01-01T00:08:00.000Z",
        },
      ],
      subagent_trajectories: [
        {
          schema_version: "ATIF-v1.8",
          session_id: ROOT_ID,
          trajectory_id: sideEarlyId,
          agent: { name: "cursor", version: "1" },
          extra: { atif_tools: { title: "Early side chat", parent_trajectory_id: ROOT_ID } },
          steps: [
            {
              step_id: 1,
              source: "user",
              message: "Earlier side question",
              timestamp: "2026-01-01T00:02:00.000Z",
              extra: { atif_tools: { selection: "Root intro text" } },
            },
          ],
        },
        {
          schema_version: "ATIF-v1.8",
          session_id: ROOT_ID,
          trajectory_id: sideLastBranchId,
          agent: { name: "cursor", version: "1" },
          extra: { atif_tools: { title: "Side chat on branch 2", parent_trajectory_id: ROOT_ID } },
          steps: [
            {
              step_id: 1,
              source: "user",
              message: "Follow up on shared phrase",
              timestamp: "2026-01-01T00:09:00.000Z",
              extra: { atif_tools: { selection: "shared phrase alpha" } },
            },
          ],
        },
        {
          schema_version: "ATIF-v1.8",
          session_id: ROOT_ID,
          trajectory_id: emptyParentId,
          agent: { name: "cursor", version: "1" },
          extra: { atif_tools: { title: "Empty bridge", parent_trajectory_id: ROOT_ID } },
          steps: [
            {
              step_id: 1,
              source: "agent",
              message: "",
              timestamp: "2026-01-01T00:10:00.000Z",
              tool_calls: [{ tool_call_id: "t1", function_name: "delegate", arguments: {} }],
            },
          ],
        },
        {
          schema_version: "ATIF-v1.8",
          session_id: ROOT_ID,
          trajectory_id: keptGrandchildId,
          agent: { name: "cursor", version: "1" },
          extra: { atif_tools: { title: "Kept grandchild", parent_trajectory_id: emptyParentId } },
          steps: [
            { step_id: 1, source: "user", message: "Real grandchild turn", timestamp: "2026-01-01T00:11:00.000Z" },
          ],
        },
      ],
    };

    const summary = inspectTrajectory(trajectory, CANVAS);
    expect(summary.cards.map((c) => [c.kind, c.depth, c.title ?? c.stepIds.join(",")])).toEqual([
      ["session", 0, "Tree Root"],
      ["session", 1, "Early side chat"],
      ["branch", 1, "3,4"],
      ["branch", 2, "5,6"],
      ["session", 3, "Side chat on branch 2"],
      ["session", 1, "Empty bridge"],
      ["session", 2, "Kept grandchild"],
    ]);

    const canvas = trajectoryToCanvas(trajectory, CANVAS);
    expect(validateCanvas(canvas)).toEqual([]);
    const branch2Id = summary.cards[3]?.id;
    const sideLastId = summary.cards[4]?.id;
    expect(canvas.edges.some((e) => e.fromNode === branch2Id && e.toNode === sideLastId)).toBe(true);
  });

  it("handles multimodal parts, non-Cursor tool-calling steps in inspect, CLI styles, and exit codes", () => {
    const multimodal: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "foreign",
      trajectory_id: "foreign-root",
      agent: { name: "claude-code", version: "2.0.0" },
      extra: { atif_tools: { title: "Multimodal" } },
      steps: [
        {
          step_id: 1,
          source: "user",
          timestamp: "2026-01-02T15:04:00.000Z",
          message: [
            { type: "text", text: "Look at " },
            { type: "image", source: { media_type: "image/png", path: "shot.png" } },
            { type: "audio", source: { media_type: "audio/wav", path: "clip.wav" } },
          ],
        },
        {
          step_id: 2,
          source: "agent",
          message: "Running tool",
          reasoning_content: "Think first",
          tool_calls: [{ tool_call_id: "call_1", function_name: "inspect", arguments: { ok: true } }],
          observation: { results: [{ source_call_id: "call_1", content: "tool output" }] },
        },
        { step_id: 3, source: "agent", message: "Reply after tool" },
        { step_id: 4, source: "agent", message: "Unexpected second reply" },
      ],
      subagent_trajectories: [
        {
          schema_version: "ATIF-v1.8",
          session_id: "foreign",
          trajectory_id: "image-only-child",
          agent: { name: "claude-code", version: "2.0.0" },
          steps: [
            {
              step_id: 1,
              source: "agent",
              message: [{ type: "image", source: { media_type: "image/png", path: "out.png" } }],
            },
          ],
        },
      ],
    };

    const summary = inspectTrajectory(multimodal, CANVAS);
    expect(summary.cardCount).toBe(2);
    expect(summary.warnings.map((w) => [w.kind, w.stepId])).toEqual([["consecutive_agent_steps", 4]]);

    const headingOut = capture(JSON.stringify(multimodal));
    expect(
      canvasMain(
        [
          "-",
          "--timezone",
          "UTC",
          "--user-style",
          "heading",
          "--color",
          "none",
          "--include-thinking",
          "--include-tools",
        ],
        headingOut.io,
      ),
    ).toBe(0);
    const headingCanvas = JSON.parse(headingOut.out()) as {
      nodes: Array<{ text: string; color?: string }>;
    };
    expect(headingCanvas.nodes[0]?.color).toBeUndefined();
    expect(headingCanvas.nodes[0]?.text).toContain("### User · Jan 2, 3:04 PM");
    expect(headingCanvas.nodes[0]?.text).toContain("[image](shot.png)");
    expect(headingCanvas.nodes[0]?.text).toContain("[audio](clip.wav)");
    expect(headingCanvas.nodes[0]?.text).toContain("*Thinking*\n\nThink first");
    expect(headingCanvas.nodes[0]?.text).toContain("**Tool** `inspect`");
    expect(headingCanvas.nodes[1]?.text).toContain("[image](out.png)");

    const quoteOut = capture(JSON.stringify(multimodal));
    expect(canvasMain(["-", "--timezone", "UTC", "--user-style", "blockquote", "--color", "4"], quoteOut.io)).toBe(0);
    const quoteCanvas = JSON.parse(quoteOut.out()) as { nodes: Array<{ text: string; color?: string }> };
    expect(quoteCanvas.nodes[0]?.color).toBe("4");
    expect(quoteCanvas.nodes[0]?.text).toContain("> **User** · Jan 2, 3:04 PM");

    const badColor = capture(JSON.stringify(multimodal));
    expect(canvasMain(["-", "--color", "red"], badColor.io)).toBe(1);
    const badTz = capture(JSON.stringify(multimodal));
    expect(canvasMain(["-", "--timezone", "Mars/Olympus"], badTz.io)).toBe(1);
    const badJson = capture("{broken");
    expect(canvasMain(["-"], badJson.io)).toBe(1);
    const badAtif = capture(JSON.stringify({ schema_version: "ATIF-v1.8", steps: [] }));
    expect(canvasMain(["-"], badAtif.io)).toBe(4);

    const missingDb = capture();
    expect(cursorMain(["export", ROOT_ID, "--db", "/nonexistent/state.vscdb"], missingDb.io)).toBe(2);
    const missingSession = capture();
    expect(cursorMain(["export", "99999999-9999-9999-9999-999999999999", "--db", glassDb()], missingSession.io)).toBe(
      3,
    );
  });
});

describe("io helpers", () => {
  it("resolves symlinked entrypoints in isDirectRun", () => {
    const dir = mkdtempSync(join(tmpdir(), "atif-link-"));
    const target = join(dir, "real.js");
    const link = join(dir, "alias.js");
    writeFileSync(target, "");
    symlinkSync(target, link);
    const saved = process.argv[1];
    process.argv[1] = link;
    try {
      expect(isDirectRun(pathToFileURL(target).href)).toBe(true);
    } finally {
      if (saved === undefined) delete process.argv[1];
      else process.argv[1] = saved;
    }
  });
});

describe("CLI pipe", () => {
  it("emits the same canvas bytes on repeated runs", () => {
    const path = glassDb();
    const exported = capture();
    expect(cursorMain(["export", ROOT_ID, "--db", path], exported.io)).toBe(0);
    const once = capture(exported.out());
    const twice = capture(exported.out());
    expect(canvasMain(["-", "--timezone", "UTC"], once.io)).toBe(0);
    expect(canvasMain(["-", "--timezone", "UTC"], twice.io)).toBe(0);
    expect(once.out()).toBe(twice.out());
    expect(once.err()).toBe("");
    const canvas = JSON.parse(once.out()) as { nodes: Array<{ x: number }>; edges: unknown[] };
    expect(validateCanvas(canvas)).toEqual([]);
    const xs = canvas.nodes.map((node) => node.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(new Set(xs).size).toBe(xs.length);
  });

  it("streams payloads larger than 64 KiB across real subprocess pipes without truncation or EAGAIN", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "atif-dist-"));
    try {
      const tscBin = resolve(process.cwd(), "node_modules/.bin/tsc");
      execFileSync(tscBin, ["--project", "tsconfig.json", "--outDir", outDir], { stdio: "pipe" });
      writeFileSync(join(outDir, "package.json"), JSON.stringify({ type: "module" }));
      const cursorCli = join(outDir, "tools/cursor-to-atif/cursor-to-atif.js");
      const canvasCli = join(outDir, "tools/atif-to-canvas/atif-to-canvas.js");

      const largeDb = writeDb((db) => {
        insertHeader(db, { id: ROOT_ID, createdAt: 1, title: "Large pipe session" });
        insertKv(db, `composerData:${ROOT_ID}`, { fullConversationHeadersOnly: [] });
        const payload = "x".repeat(3000);
        for (let i = 0; i < 60; i += 1) {
          const sec = String(i).padStart(2, "0");
          insertKv(db, `bubbleId:${ROOT_ID}:u-${sec}`, {
            type: 1,
            createdAt: `2026-01-01T00:00:${sec}.000Z`,
            text: `Prompt ${i}: ${payload}`,
          });
          insertKv(db, `bubbleId:${ROOT_ID}:a-${sec}`, {
            type: 2,
            createdAt: `2026-01-01T00:00:${sec}.500Z`,
            text: `Answer ${i}: ${payload}`,
          });
        }
      });

      const cursorProc = spawn(process.execPath, [cursorCli, "export", ROOT_ID, "--db", largeDb], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const canvasProc = spawn(process.execPath, [canvasCli, "-", "--timezone", "UTC"], {
        stdio: ["pipe", "pipe", "pipe"],
      });

      let atifBytes = 0;
      cursorProc.stdout.on("data", (chunk: Buffer) => {
        atifBytes += chunk.length;
      });
      cursorProc.stdout.pipe(canvasProc.stdin);

      const canvasChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      canvasProc.stdout.on("data", (chunk: Buffer) => canvasChunks.push(chunk));
      cursorProc.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
      canvasProc.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));

      const [cursorCode, canvasCode] = await Promise.all([
        new Promise<number | null>((resolveExit) => cursorProc.on("close", resolveExit)),
        new Promise<number | null>((resolveExit) => canvasProc.on("close", resolveExit)),
      ]);

      expect(Buffer.concat(errChunks).toString("utf8")).toBe("");
      expect(cursorCode).toBe(0);
      expect(canvasCode).toBe(0);
      expect(atifBytes).toBeGreaterThan(180_000);

      const canvasRaw = Buffer.concat(canvasChunks).toString("utf8");
      expect(canvasRaw.length).toBeGreaterThan(180_000);
      const canvas = JSON.parse(canvasRaw) as { nodes: Array<{ text: string }> };
      expect(validateCanvas(canvas)).toEqual([]);
      expect(canvas.nodes).toHaveLength(1);
      expect(canvas.nodes[0]?.text).toContain("Prompt 59:");
      expect(canvas.nodes[0]?.text).toContain("Answer 59:");

      const runPipe = async (
        exporterCli: string,
        exporterArgs: string[],
      ): Promise<{ cursorCode: number | null; exporterCode: number | null; out: string; err: string }> => {
        const producer = spawn(process.execPath, [cursorCli, "export", ROOT_ID, "--db", largeDb], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        const consumer = spawn(process.execPath, [exporterCli, ...exporterArgs], {
          stdio: ["pipe", "pipe", "pipe"],
        });
        producer.stdout.pipe(consumer.stdin);
        const outChunks: Buffer[] = [];
        const errChunksLocal: Buffer[] = [];
        consumer.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
        producer.stderr.on("data", (chunk: Buffer) => errChunksLocal.push(chunk));
        consumer.stderr.on("data", (chunk: Buffer) => errChunksLocal.push(chunk));
        const [pCode, cCode] = await Promise.all([
          new Promise<number | null>((resolveExit) => producer.on("close", resolveExit)),
          new Promise<number | null>((resolveExit) => consumer.on("close", resolveExit)),
        ]);
        return {
          cursorCode: pCode,
          exporterCode: cCode,
          out: Buffer.concat(outChunks).toString("utf8"),
          err: Buffer.concat(errChunksLocal).toString("utf8"),
        };
      };

      const mdPipe = await runPipe(join(outDir, "tools/atif-to-md/atif-to-md.js"), ["-", "--timezone", "UTC"]);
      expect(mdPipe.err).toBe("");
      expect(mdPipe.cursorCode).toBe(0);
      expect(mdPipe.exporterCode).toBe(0);
      expect(mdPipe.out.length).toBeGreaterThan(180_000);
      expect(mdPipe.out).toMatch(/^# /);
      expect(mdPipe.out).toContain("Prompt 59:");
      expect(mdPipe.out).toContain("Answer 59:");

      const htmlPipe = await runPipe(join(outDir, "tools/atif-to-html/atif-to-html.js"), ["-", "--timezone", "UTC"]);
      expect(htmlPipe.err).toBe("");
      expect(htmlPipe.cursorCode).toBe(0);
      expect(htmlPipe.exporterCode).toBe(0);
      expect(htmlPipe.out.length).toBeGreaterThan(180_000);
      expect(htmlPipe.out.startsWith("<!doctype html>\n")).toBe(true);
      expect(htmlPipe.out).toContain("Prompt 59:");
      expect(htmlPipe.out).toContain("Answer 59:");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

function branchedInput(): Trajectory {
  return {
    schema_version: "ATIF-v1.8",
    session_id: "root",
    trajectory_id: "root",
    agent: { name: "cursor", version: "1" },
    extra: { atif_tools: { title: "Root", deeplink: "cursor://anysphere.cursor-deeplink/agent?id=root" } },
    steps: [
      { step_id: 1, source: "user", message: "Alpha paragraph for matching" },
      {
        step_id: 2,
        source: "user",
        message: "Continue",
        extra: { atif_tools: { selection: "Alpha paragraph" } },
      },
    ],
  };
}

function capture(stdin = ""): { io: Io; out: () => string; err: () => string } {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdin: () => stdin,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      isTTY: false,
    },
    out: () => stdout,
    err: () => stderr,
  };
}
