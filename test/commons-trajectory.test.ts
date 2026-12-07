import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { Trajectory } from "../src/commons/atif/types.js";
import { readAtifInput, writeText, type Io } from "../src/commons/io.js";
import { formatMetricsSummary, parseTimeZone } from "../src/commons/trajectory/format.js";
import { buildTrajectoryTree, preorder, stepHasRenderableContent } from "../src/commons/trajectory/tree.js";

function makeIo(stdin = "", isTTY = false): { io: Io; out: () => string; err: () => string } {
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
      isTTY,
    },
    out: () => stdout,
    err: () => stderr,
  };
}

describe("commons trajectory and io helpers", () => {
  it("writes text to stdout or creates missing parent directories for -o", () => {
    const cap = makeIo();
    writeText(cap.io, "hello\n");
    expect(cap.out()).toBe("hello\n");

    const dir = mkdtempSync(join(tmpdir(), "atif-write-text-"));
    try {
      const target = join(dir, "nested", "out.md");
      writeText(cap.io, "saved\n", target);
      expect(readFileSync(target, "utf8")).toBe("saved\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates ATIF JSON input and throws ToolError with exit code 1 or 4", () => {
    const valid: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "s1",
      trajectory_id: "t1",
      agent: { name: "cursor", version: "1" },
      steps: [{ step_id: 1, source: "user", message: "Hi" }],
    };
    const parsed = readAtifInput("-", makeIo(JSON.stringify(valid)).io, "HELP");
    expect(parsed.trajectory_id).toBe("t1");

    expect(() => readAtifInput("-", makeIo("{not json").io, "HELP")).toThrowError(/invalid JSON/);
    try {
      readAtifInput("-", makeIo(JSON.stringify({ schema_version: "ATIF-v1.8" })).io, "HELP");
      expect.unreachable("should have failed validation");
    } catch (error) {
      expect((error as { exitCode?: number }).exitCode).toBe(4);
    }
    try {
      readAtifInput(undefined, makeIo("", true).io, "HELP");
      expect.unreachable("should reject TTY stdin with no path");
    } catch (error) {
      expect((error as { exitCode?: number }).exitCode).toBe(1);
    }
  });

  it("builds shared trajectory trees and formats metrics summaries", () => {
    const traj: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "root",
      trajectory_id: "root",
      agent: { name: "cursor", version: "1" },
      steps: [{ step_id: 1, source: "user", message: "Hello" }],
    };
    const tree = buildTrajectoryTree(traj, { includeTools: false, includeThinking: false, branches: true });
    expect(preorder(tree)).toHaveLength(1);
    expect(parseTimeZone("UTC")).toBe("UTC");
    expect(
      formatMetricsSummary({
        total_steps: 4,
        total_prompt_tokens: 1200,
        total_completion_tokens: 340,
        total_cached_tokens: 500,
        total_cost_usd: 0.0125,
      }),
    ).toBe("4 steps, 1,200 prompt tokens, 340 completion tokens, 500 cached tokens, $0.0125");
    expect(formatMetricsSummary({})).toBeUndefined();
  });

  it("traverses nested subagent_trajectories recursively and treats observation-only steps as renderable with tools", () => {
    const nested: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "root",
      trajectory_id: "root",
      agent: { name: "cursor", version: "1" },
      steps: [{ step_id: 1, source: "user", message: "Root prompt" }],
      subagent_trajectories: [
        {
          schema_version: "ATIF-v1.8",
          session_id: "root",
          trajectory_id: "child",
          agent: { name: "cursor", version: "1" },
          steps: [{ step_id: 1, source: "user", message: "Child prompt" }],
          subagent_trajectories: [
            {
              schema_version: "ATIF-v1.8",
              session_id: "root",
              trajectory_id: "grandchild",
              agent: { name: "cursor", version: "1" },
              steps: [{ step_id: 1, source: "user", message: "Grandchild prompt" }],
            },
          ],
        },
      ],
    };
    const nodes = preorder(
      buildTrajectoryTree(nested, { includeTools: false, includeThinking: false, branches: true }),
    );
    expect(nodes.map((n) => [n.trajectoryId, n.depth])).toEqual([
      ["root", 0],
      ["child", 1],
      ["grandchild", 2],
    ]);

    const obsOnlyStep = {
      step_id: 1,
      source: "agent" as const,
      message: "",
      observation: { results: [{ content: "background log" }] },
    };
    expect(stepHasRenderableContent(obsOnlyStep, { includeTools: false, includeThinking: false, branches: true })).toBe(
      false,
    );
    expect(stepHasRenderableContent(obsOnlyStep, { includeTools: true, includeThinking: false, branches: true })).toBe(
      true,
    );
  });
});
