import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { Trajectory } from "../src/commons/atif/types.js";
import type { Io } from "../src/commons/io.js";
import { main as mdMain } from "../src/tools/atif-to-md/atif-to-md.js";
import { trajectoryToMarkdown } from "../src/tools/atif-to-md/markdown/render.js";
import type { MarkdownOptions } from "../src/tools/atif-to-md/markdown/types.js";
import { main as cursorMain } from "../src/tools/cursor-to-atif/cursor-to-atif.js";
import { glassDb, ROOT_ID } from "./fixture.js";

const MD_OPTS: MarkdownOptions = {
  timeZone: "UTC",
  includeTools: false,
  includeThinking: false,
  branches: true,
  deeplinks: true,
};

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

function richTrajectory(): Trajectory {
  return {
    schema_version: "ATIF-v1.8",
    session_id: "root-1",
    trajectory_id: "root-1",
    agent: { name: "cursor", version: "2.0.0", model_name: "claude-sonnet" },
    final_metrics: { total_steps: 3, total_prompt_tokens: 1000, total_completion_tokens: 250, total_cost_usd: 0.015 },
    extra: {
      atif_tools: {
        title: "Investigate [bug] in parser",
        workspace: "/work/repo",
        deeplink: "cursor://anysphere.cursor-deeplink/agent?id=root-1",
      },
    },
    steps: [
      { step_id: 1, timestamp: "2026-01-02T15:00:00Z", source: "system", message: "Follow strict rules." },
      { step_id: 2, timestamp: "2026-01-02T15:01:00Z", source: "system", message: "   " },
      { step_id: 3, timestamp: "2026-01-02T15:04:00Z", source: "user", message: "Inspect foo.ts\n\nCheck edge cases." },
      {
        step_id: 4,
        timestamp: "2026-01-02T15:05:00Z",
        source: "agent",
        reasoning_content: "Let me inspect the file first.",
        message: [
          { type: "text", text: "Here is the screenshot:\n" },
          { type: "image", source: { media_type: "image/png", path: "shot.png" } },
          { type: "text", text: "\n" },
          { type: "audio", source: { media_type: "audio/wav", path: "clip.wav" } },
        ],
        tool_calls: [
          {
            tool_call_id: "tc-1",
            function_name: "read_file",
            arguments: { path: "README.md", note: "has ```triple``` backticks" },
          },
        ],
        observation: {
          results: [
            {
              source_call_id: "tc-1",
              content: "Example:\n```ts\nconst x = 1;\n```\nDone.",
            },
          ],
        },
      },
      {
        step_id: 5,
        timestamp: "2026-01-02T15:06:00Z",
        source: "user",
        message: "",
        extra: { atif_tools: { selection: "Inspect foo.ts" } },
      },
      {
        step_id: 6,
        timestamp: "2026-01-02T15:07:00Z",
        source: "agent",
        message: "Follow-up answer on branch.",
      },
    ],
    subagent_trajectories: [
      {
        schema_version: "ATIF-v1.8",
        session_id: "root-1",
        trajectory_id: "sub-1",
        agent: { name: "cursor", version: "2.0.0" },
        extra: {
          atif_tools: {
            title: "Side chat",
            deeplink: "cursor://anysphere.cursor-deeplink/agent?id=sub-1",
            parent_trajectory_id: "root-1",
          },
        },
        steps: [
          {
            step_id: 1,
            timestamp: "2026-01-02T15:08:00Z",
            source: "user",
            message: "What about line 42?",
            extra: { atif_tools: { selection: "Check edge cases." } },
          },
          { step_id: 2, timestamp: "2026-01-02T15:09:00Z", source: "agent", message: "Line 42 is safe." },
        ],
      },
    ],
  };
}

describe("atif-to-md", () => {
  it("renders pure tool-agnostic Markdown with headings, metadata, branches, subagents, and safe fences", () => {
    const md = trajectoryToMarkdown(richTrajectory(), {
      ...MD_OPTS,
      includeTools: true,
      includeThinking: true,
    });

    expect(
      md.startsWith("# [Investigate \\[bug\\] in parser](cursor://anysphere.cursor-deeplink/agent?id=root-1)\n"),
    ).toBe(true);
    expect(md).not.toMatch(/^---\n/);
    expect(md).toContain("- Agent: cursor 2.0.0");
    expect(md).toContain("- Model: claude-sonnet");
    expect(md).toContain("- Workspace: `/work/repo`");
    expect(md).toContain("- Metrics: 3 steps, 1,000 prompt tokens, 250 completion tokens, $0.0150");
    expect(md).toContain("> **System** · Jan 2, 3:00 PM\n> Follow strict rules.");
    expect(md).not.toContain("3:01 PM");
    expect(md).toContain("> **User** · Jan 2, 3:04 PM\n> Inspect foo.ts\n>\n> Check edge cases.");
    expect(md).toContain(
      "## Branch · Jan 2, 3:06 PM\n\n> Inspect foo.ts\n\n> **User** · Jan 2, 3:06 PM\n\nFollow-up answer on branch.",
    );
    expect(md).toContain("![image](shot.png)");
    expect(md).toContain("[audio](clip.wav)");
    expect(md).toContain("*Thinking*\n\nLet me inspect the file first.");
    expect(md).toContain("**Tool** `read_file`");
    expect(md).toContain("````json\n");
    expect(md).toContain("````\nExample:\n```ts\nconst x = 1;\n```\nDone.\n````");
    expect(md).toContain("\n---\n\n## [Side chat](cursor://anysphere.cursor-deeplink/agent?id=sub-1)\n");
    expect(md).not.toMatch(/<(?:details|summary|div|span)\b/i);
    expect(md).not.toContain("[!note");
    expect(md.endsWith("\n")).toBe(true);
  });

  it("honors --no-deeplinks, --no-branches, and omits tools and thinking by default", () => {
    const md = trajectoryToMarkdown(richTrajectory(), {
      ...MD_OPTS,
      branches: false,
      deeplinks: false,
    });
    expect(md.startsWith("# Investigate [bug] in parser\n")).toBe(true);
    expect(md).not.toContain("cursor://");
    expect(md).not.toContain("## Branch");
    expect(md).not.toContain("*Thinking*");
    expect(md).not.toContain("**Tool**");
  });

  it("caps Markdown heading levels at level 6 for deeply nested subagents", () => {
    const subs: Trajectory[] = [];
    for (let i = 1; i <= 7; i += 1) {
      subs.push({
        schema_version: "ATIF-v1.8",
        session_id: "deep",
        trajectory_id: `sub-${i}`,
        agent: { name: "cursor", version: "1" },
        extra: { atif_tools: { title: `Level ${i}`, parent_trajectory_id: i === 1 ? "deep" : `sub-${i - 1}` } },
        steps: [{ step_id: 1, source: "user", message: `Msg ${i}` }],
      });
    }
    const root: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "deep",
      trajectory_id: "deep",
      agent: { name: "cursor", version: "1" },
      extra: { atif_tools: { title: "Root" } },
      steps: [{ step_id: 1, source: "user", message: "Start" }],
      subagent_trajectories: subs,
    };
    const md = trajectoryToMarkdown(root, MD_OPTS);
    expect(md).toContain("###### Level 5");
    expect(md).toContain("###### Level 6");
    expect(md).toContain("###### Level 7");
    expect(md).not.toContain("#######");
  });

  it("handles CLI flags, file input, -o output, exit codes, and cursor-to-atif pipe", () => {
    const help = capture();
    expect(mdMain(["--help"], help.io)).toBe(0);
    expect(help.out()).toContain("atif-to-md");

    const badFlag = capture();
    expect(mdMain(["--unknown"], badFlag.io)).toBe(1);

    const invalidAtif = capture(JSON.stringify({ schema_version: "ATIF-v1.8" }));
    expect(mdMain(["-"], invalidAtif.io)).toBe(4);

    const dbPath = glassDb();
    const exported = capture();
    expect(cursorMain(["export", ROOT_ID, "--db", dbPath], exported.io)).toBe(0);

    const dir = mkdtempSync(join(tmpdir(), "atif-md-cli-"));
    try {
      const inPath = join(dir, "session.json");
      const outPath = join(dir, "nested", "session.md");
      writeFileSync(inPath, exported.out());
      const res = capture();
      expect(mdMain([inPath, "--timezone", "UTC", "-o", outPath], res.io)).toBe(0);
      expect(res.err()).toBe("");
      const written = readFileSync(outPath, "utf8");
      expect(written).toMatch(/^# /);
      expect(written).toContain("> **User**");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves nested subagents, all observations, indentation, flat/root selections, visualizations, media rebasing, and huge backtick runs", () => {
    const traj: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "r1",
      trajectory_id: "r1",
      agent: { name: "cursor", version: "1" },
      extra: { atif_tools: { title: "Root" } },
      steps: [
        {
          step_id: 1,
          source: "user",
          message: "Opening question",
          extra: { atif_tools: { selection: "Opening root quote" } },
        },
        {
          step_id: 2,
          source: "agent",
          message: [
            {
              type: "text",
              text: 'Chart: <cursor-content kind="visualization" src="charts/plot (1).html"></cursor-content>\n\n```html\n<cursor-content kind="visualization" src="keep.html"></cursor-content>\n```\n',
            },
            { type: "image", source: { media_type: "image/png", path: "images/shot (1).png" } },
          ],
          tool_calls: [{ tool_call_id: "c1", function_name: "run", arguments: {} }],
          observation: {
            results: [
              { source_call_id: "c1", content: "    first indented result" },
              { source_call_id: "c1", content: "second result for same call" },
              { content: "unidentified observation" },
            ],
          },
        },
        {
          step_id: 3,
          source: "user",
          message: "",
          extra: { atif_tools: { selection: "Follow-up flat selection" } },
        },
      ],
      subagent_trajectories: [
        {
          schema_version: "ATIF-v1.8",
          session_id: "r1",
          trajectory_id: "child-1",
          agent: { name: "cursor", version: "1" },
          extra: { atif_tools: { title: "Child" } },
          steps: [{ step_id: 1, source: "user", message: "Child msg" }],
          subagent_trajectories: [
            {
              schema_version: "ATIF-v1.8",
              session_id: "r1",
              trajectory_id: "grand-1",
              agent: { name: "cursor", version: "1" },
              extra: { atif_tools: { title: "Grandchild" } },
              steps: [{ step_id: 1, source: "user", message: "Grandchild msg" }],
            },
          ],
        },
      ],
    };

    const md = trajectoryToMarkdown(traj, {
      ...MD_OPTS,
      includeTools: true,
      branches: false,
      mediaBaseDir: "/tmp/proj/run",
      outputBaseDir: "/tmp/proj/reports",
    });

    expect(md).toContain("> Opening root quote");
    expect(md).toContain("> Follow-up flat selection");
    expect(md).toContain("### Grandchild");
    expect(md).toContain("Grandchild msg");
    expect(md).toContain("    first indented result");
    expect(md).toContain("second result for same call");
    expect(md).toContain("unidentified observation");
    expect(md).toContain("[Visualization: plot (1).html](<../run/charts/plot (1).html>)");
    expect(md).toContain('<cursor-content kind="visualization" src="keep.html"></cursor-content>');
    expect(md).toContain("![image](<../run/images/shot (1).png>)");

    // Verify large number of backtick runs does not overflow call stack in Math.max
    const manyTicks = "`a` ".repeat(150_000);
    const bigTraj: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "big",
      trajectory_id: "big",
      agent: { name: "cursor", version: "1" },
      steps: [
        {
          step_id: 1,
          source: "agent",
          message: "",
          tool_calls: [{ tool_call_id: "t1", function_name: "dump", arguments: {} }],
          observation: { results: [{ source_call_id: "t1", content: manyTicks }] },
        },
      ],
    };
    expect(() => trajectoryToMarkdown(bigTraj, { ...MD_OPTS, includeTools: true })).not.toThrow();
  });
});
