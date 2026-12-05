import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { validateTrajectory } from "../src/commons/atif/validate.js";
import type { JsonObject, Trajectory } from "../src/commons/atif/types.js";
import { cardIdForSession } from "../src/tools/atif-to-canvas/canvas/layout.js";
import { trajectoryToCanvas } from "../src/tools/atif-to-canvas/canvas/render.js";
import { validateCanvas, type CanvasOptions } from "../src/tools/atif-to-canvas/canvas/types.js";
import { main as canvasMain } from "../src/tools/atif-to-canvas/atif-to-canvas.js";
import { main as cursorMain } from "../src/tools/cursor-to-atif/cursor-to-atif.js";
import type { Io } from "../src/commons/io.js";
import { openReadOnly } from "../src/tools/cursor-to-atif/cursor/db.js";
import { exportTrajectory, listSessions, type ExportOptions } from "../src/tools/cursor-to-atif/cursor/extract.js";
import {
  CHILD_ID,
  EXPLORE_ID,
  GRANDCHILD_ID,
  ROOT_ID,
  glassDb,
  insertHeader,
  insertKv,
  writeDb,
} from "./fixture.js";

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

function cursorExtra(value: JsonObject | undefined): Record<string, unknown> {
  const cursor = value?.["cursor"];
  if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) return {};
  return cursor as Record<string, unknown>;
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
      subagent_trajectories: [minimalTrajectory({ trajectory_id: "same" }), minimalTrajectory({ trajectory_id: "same" })],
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
      expect(cursorExtra(agent?.extra)["preceded_by_tool"]).toBe(true);
      expect(cursorExtra(agent?.extra)["thinking_duration_ms"]).toBe(15);
      expect(cursorExtra(agent?.extra)["turn_duration_ms"]).toBe(40);
      expect(cursorExtra(trajectory.extra)["title"]).toBe("Glass root");
      expect(cursorExtra(trajectory.extra)["workspace"]).toBe("/work/alpha");
      expect(cursorExtra(trajectory.extra)["subagent_type"]).toBeNull();

      const ids = (trajectory.subagent_trajectories ?? []).map((sub) => sub.trajectory_id);
      expect(ids).toEqual([CHILD_ID, GRANDCHILD_ID]);
      const child = trajectory.subagent_trajectories?.[0];
      expect(child?.session_id).toBe(ROOT_ID);
      expect(cursorExtra(child?.extra)["parent_trajectory_id"]).toBe(ROOT_ID);
      expect(cursorExtra(child?.steps[0]?.extra)["selection"]).toBe("Hello");
      expect(cursorExtra(child?.steps[0]?.extra)["selection_agent"]).toBe(ROOT_ID);
      expect(child?.steps[0]?.message).toBe("Please elaborate");
      expect(cursorExtra(trajectory.subagent_trajectories?.[1]?.extra)["parent_trajectory_id"]).toBe(CHILD_ID);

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
      expect(cursorExtra(trajectory.extra)["title"]).toBe("From KV");
      expect(cursorExtra(trajectory.extra)["workspace"]).toBe("/work/kv");
    } finally {
      kvDb.close();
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
    expect(canvas.nodes.map((node) => node.id)).toEqual([cardIdForSession("root-traj"), cardIdForSession("child-traj")]);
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
    expect(canvas.nodes.every((node) => node.color === "#cccccc" && node.width === 740 && node.height === 480)).toBe(true);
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
        extra: { cursor: { title: "Root", deeplink: "cursor://anysphere.cursor-deeplink/agent?id=root" } },
        steps: [
          { step_id: 1, source: "user", message: "Alpha paragraph for matching", timestamp: "2026-01-01T00:00:00.000Z" },
          { step_id: 2, source: "agent", message: "Noted." },
          {
            step_id: 3,
            source: "user",
            message: "Continue",
            timestamp: "2026-01-01T00:05:00.000Z",
            extra: { cursor: { selection: "Alpha paragraph" } },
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
});

function branchedInput(): Trajectory {
  return {
    schema_version: "ATIF-v1.8",
    session_id: "root",
    trajectory_id: "root",
    agent: { name: "cursor", version: "1" },
    extra: { cursor: { title: "Root", deeplink: "cursor://anysphere.cursor-deeplink/agent?id=root" } },
    steps: [
      { step_id: 1, source: "user", message: "Alpha paragraph for matching" },
      {
        step_id: 2,
        source: "user",
        message: "Continue",
        extra: { cursor: { selection: "Alpha paragraph" } },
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
