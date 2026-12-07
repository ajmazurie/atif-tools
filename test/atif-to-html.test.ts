import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { Trajectory } from "../src/commons/atif/types.js";
import type { Io } from "../src/commons/io.js";
import type { DocumentOptions } from "../src/commons/trajectory/format.js";
import { main as htmlMain } from "../src/tools/atif-to-html/atif-to-html.js";
import { trajectoryToHtml } from "../src/tools/atif-to-html/html/render.js";
import { main as cursorMain } from "../src/tools/cursor-to-atif/cursor-to-atif.js";
import { glassDb, ROOT_ID } from "./fixture.js";

const HTML_OPTS: DocumentOptions = {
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

function sampleTrajectory(withBranch: boolean): Trajectory {
  return {
    schema_version: "ATIF-v1.8",
    session_id: "root-html",
    trajectory_id: "root-html",
    agent: { name: "cursor", version: "2.1.0", model_name: "claude-opus" },
    final_metrics: { total_steps: 2, total_prompt_tokens: 800, total_completion_tokens: 200, total_cost_usd: 0.02 },
    extra: {
      atif_tools: {
        title: "HTML <Review>",
        workspace: "/work/app",
        deeplink: "cursor://anysphere.cursor-deeplink/agent?id=root-html",
      },
    },
    steps: [
      { step_id: 1, timestamp: "2026-01-02T15:00:00Z", source: "system", message: "System instructions." },
      { step_id: 2, timestamp: "2026-01-02T15:01:00Z", source: "system", message: "   " },
      { step_id: 3, timestamp: "2026-01-02T15:04:00Z", source: "user", message: "Check `</script>` handling." },
      {
        step_id: 4,
        timestamp: "2026-01-02T15:05:00Z",
        source: "agent",
        model_name: "claude-opus",
        metrics: { prompt_tokens: 400, completion_tokens: 100, cost_usd: 0.01 },
        reasoning_content: "Thinking through escaping.",
        message: [
          { type: "text", text: "Safe output with </script> and **bold**." },
          { type: "image", source: { media_type: "image/png", path: "diagram.png" } },
          { type: "audio", source: { media_type: "audio/wav", path: "voice.wav" } },
        ],
        tool_calls: [{ tool_call_id: "c1", function_name: "grep", arguments: { pattern: "</script>" } }],
        observation: { results: [{ source_call_id: "c1", content: "found </script> in file" }] },
      },
      ...(withBranch
        ? [
            {
              step_id: 5,
              timestamp: "2026-01-02T15:06:00Z",
              source: "user" as const,
              message: "Dive deeper",
              extra: { atif_tools: { selection: "Safe output" } },
            },
            {
              step_id: 6,
              timestamp: "2026-01-02T15:07:00Z",
              source: "agent" as const,
              message: "Deeper explanation.",
            },
          ]
        : []),
    ],
  };
}

describe("atif-to-html", () => {
  it("emits a self-contained HTML5 document without external assets and omits sidebar for single-node sessions", () => {
    const html = trajectoryToHtml(sampleTrajectory(false), HTML_OPTS);
    expect(html.startsWith("<!doctype html>\n")).toBe(true);
    expect(html).toContain("<title>HTML &lt;Review&gt;</title>");
    expect(html).toContain("<style>");
    expect(html).toContain("white-space: pre-wrap;");
    expect(html).toContain("overflow-wrap: anywhere;");
    expect(html).toContain("<script>");
    expect(html).not.toMatch(/<link\b[^>]+href=/i);
    expect(html).not.toMatch(/<script\b[^>]+src=/i);
    expect(html).not.toContain('class="tree-nav"');
    expect(html).not.toContain('<details class="thinking">');
    expect(html).not.toContain('<details class="tool-call">');
    expect(html).not.toContain('id="toggle-details"');
    expect(html).not.toContain("3:01 PM");
    expect(html).toContain('href="cursor://anysphere.cursor-deeplink/agent?id=root-html"');
    expect(html).toContain("400 prompt tokens, 100 completion tokens, $0.0100");
    expect(html).toContain('<img src="diagram.png" alt="image">');
    expect(html).toContain('<audio controls src="voice.wav"></audio>');
    expect(html.match(/<\/script>/gi)).toHaveLength(1);
  });

  it("renders sidebar navigation, native details blocks, and honors --no-deeplinks and --no-branches", () => {
    const html = trajectoryToHtml(sampleTrajectory(true), {
      ...HTML_OPTS,
      includeTools: true,
      includeThinking: true,
    });
    expect(html).toContain('class="tree-nav"');
    expect(html).toContain('href="#node-');
    expect(html).toContain('<details class="thinking"><summary>Thinking</summary>');
    expect(html).toContain('<details class="tool-call"><summary>Tool: <code>grep</code></summary>');
    expect(html).toContain('id="toggle-details"');
    expect(html.match(/<\/script>/gi)).toHaveLength(1);

    const flat = trajectoryToHtml(sampleTrajectory(true), {
      ...HTML_OPTS,
      branches: false,
      deeplinks: false,
    });
    expect(flat).not.toContain('class="tree-nav"');
    expect(flat).not.toContain("cursor://anysphere.cursor-deeplink");
  });

  it("handles CLI flags, file input, -o output, exit codes, and cursor-to-atif pipe", () => {
    const help = capture();
    expect(htmlMain(["--help"], help.io)).toBe(0);
    expect(help.out()).toContain("atif-to-html");

    const badTz = capture(JSON.stringify(sampleTrajectory(false)));
    expect(htmlMain(["-", "--timezone", "Mars/Olympus"], badTz.io)).toBe(1);

    const invalid = capture(JSON.stringify({ schema_version: "ATIF-v1.8" }));
    expect(htmlMain(["-"], invalid.io)).toBe(4);

    const dbPath = glassDb();
    const exported = capture();
    expect(cursorMain(["export", ROOT_ID, "--db", dbPath], exported.io)).toBe(0);

    const dir = mkdtempSync(join(tmpdir(), "atif-html-cli-"));
    try {
      const inPath = join(dir, "session.json");
      const outPath = join(dir, "nested", "session.html");
      writeFileSync(inPath, exported.out());
      const res = capture();
      expect(htmlMain([inPath, "--timezone", "UTC", "--include-tools", "-o", outPath], res.io)).toBe(0);
      expect(res.err()).toBe("");
      const written = readFileSync(outPath, "utf8");
      expect(written.startsWith("<!doctype html>\n")).toBe(true);
      expect(written).toContain('class="tree-nav"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves nested subagents, all observations, literal text-part observations, flat/root selections, and media rebasing", () => {
    const traj: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "h1",
      trajectory_id: "h1",
      agent: { name: "cursor", version: "1" },
      extra: { atif_tools: { title: "Root" } },
      steps: [
        {
          step_id: 1,
          source: "user",
          message: "Opening",
          extra: { atif_tools: { selection: "Root opening selection" } },
        },
        {
          step_id: 2,
          source: "agent",
          message: [{ type: "image", source: { media_type: "image/png", path: "images/pic.png" } }],
          tool_calls: [{ tool_call_id: "c1", function_name: "cat", arguments: {} }],
          observation: {
            results: [
              { source_call_id: "c1", content: "    indented line" },
              { source_call_id: "c1", content: [{ type: "text", text: "# literal not heading" }] },
              { content: "detached observation" },
            ],
          },
        },
        {
          step_id: 3,
          source: "user",
          message: "",
          extra: { atif_tools: { selection: "Flat selection text" } },
        },
      ],
      subagent_trajectories: [
        {
          schema_version: "ATIF-v1.8",
          session_id: "h1",
          trajectory_id: "c-1",
          agent: { name: "cursor", version: "1" },
          extra: { atif_tools: { title: "Child" } },
          steps: [{ step_id: 1, source: "user", message: "Child msg" }],
          subagent_trajectories: [
            {
              schema_version: "ATIF-v1.8",
              session_id: "h1",
              trajectory_id: "g-1",
              agent: { name: "cursor", version: "1" },
              extra: { atif_tools: { title: "Grandchild" } },
              steps: [{ step_id: 1, source: "user", message: "Grandchild msg" }],
            },
          ],
        },
      ],
    };

    const html = trajectoryToHtml(traj, {
      ...HTML_OPTS,
      includeTools: true,
      branches: false,
      mediaBaseDir: "/tmp/proj/run",
      outputBaseDir: "/tmp/proj/reports",
    });

    expect(html).toContain("Root opening selection");
    expect(html).toContain("Flat selection text");
    expect(html).toContain("Grandchild");
    expect(html).toContain("Grandchild msg");
    expect(html).toContain("<pre><code>    indented line</code></pre>");
    expect(html).toContain("<pre><code># literal not heading</code></pre>");
    expect(html).not.toContain("<h1>literal not heading</h1>");
    expect(html).toContain("detached observation");
    expect(html).toContain('<img src="../run/images/pic.png" alt="image">');
    expect(html).toContain('addEventListener("beforeprint"');
    expect(html).toContain('addEventListener("afterprint"');
  });

  it("links parent text snippets to child sections across inline Markdown, timestamps, overlaps, and existing links", () => {
    const traj: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "link-root",
      trajectory_id: "link-root",
      agent: { name: "cursor", version: "1" },
      extra: { atif_tools: { title: "Parent Session" } },
      steps: [
        { step_id: 1, timestamp: "2026-01-02T15:00:00Z", source: "user", message: "Explain architecture" },
        {
          step_id: 2,
          timestamp: "2026-01-02T15:01:00Z",
          source: "agent",
          message:
            "Early mention of `evergreenFacts` and [API docs](https://example.com/docs) for Bob's & Alice's flow.",
        },
        {
          step_id: 3,
          timestamp: "2026-01-02T15:04:00Z",
          source: "user",
          message: "More detail on evergreenFacts",
        },
        {
          step_id: 4,
          timestamp: "2026-01-02T15:05:00Z",
          source: "agent",
          message: "Later mention of `evergreenFacts` with **strong emphasis** and `src/file.ts` details.",
        },
        {
          step_id: 5,
          timestamp: "2026-01-02T15:09:00Z",
          source: "agent",
          message: "Final mention of `evergreenFacts` after side-chat.",
        },
      ],
      subagent_trajectories: [
        {
          schema_version: "ATIF-v1.8",
          session_id: "link-root",
          trajectory_id: "sub-inline",
          agent: { name: "cursor", version: "1" },
          extra: { atif_tools: { title: "Inline Code Child", parent_trajectory_id: "link-root" } },
          steps: [
            {
              step_id: 1,
              timestamp: "2026-01-02T15:06:00Z",
              source: "user",
              message: "Dive into file",
              extra: { atif_tools: { selection: "evergreenFacts with strong emphasis and src/file.ts" } },
            },
            { step_id: 2, timestamp: "2026-01-02T15:06:30Z", source: "agent", message: "Explained." },
          ],
        },
        {
          schema_version: "ATIF-v1.8",
          session_id: "link-root",
          trajectory_id: "sub-overlap",
          agent: { name: "cursor", version: "1" },
          extra: { atif_tools: { title: "Overlap Child", parent_trajectory_id: "link-root" } },
          steps: [
            {
              step_id: 1,
              timestamp: "2026-01-02T15:07:00Z",
              source: "user",
              message: "Explain evergreenFacts",
              extra: { atif_tools: { selection: "evergreenFacts" } },
            },
            { step_id: 2, timestamp: "2026-01-02T15:07:30Z", source: "agent", message: "Overlap answered." },
          ],
        },
        {
          schema_version: "ATIF-v1.8",
          session_id: "link-root",
          trajectory_id: "sub-existing-link",
          agent: { name: "cursor", version: "1" },
          extra: { atif_tools: { title: "Existing Link Child", parent_trajectory_id: "link-root" } },
          steps: [
            {
              step_id: 1,
              timestamp: "2026-01-02T15:02:00Z",
              source: "user",
              message: "About API docs",
              extra: { atif_tools: { selection: "API docs for Bob's & Alice's" } },
            },
            { step_id: 2, timestamp: "2026-01-02T15:02:30Z", source: "agent", message: "Docs explained." },
          ],
        },
        {
          schema_version: "ATIF-v1.8",
          session_id: "link-root",
          trajectory_id: "sub-unmatched",
          agent: { name: "cursor", version: "1" },
          extra: { atif_tools: { title: "Unmatched Child", parent_trajectory_id: "link-root" } },
          steps: [
            {
              step_id: 1,
              timestamp: "2026-01-02T15:08:00Z",
              source: "user",
              message: "Elsewhere",
              extra: { atif_tools: { selection: "text that does not exist in parent" } },
            },
          ],
        },
      ],
    };

    const html = trajectoryToHtml(traj, HTML_OPTS);

    // Inline Markdown crossing match emits only the pill link (no hyperlink wrapping the quoted text)
    const inlineNodeMatch =
      /id="node-([0-9a-f]+)"[^>]*>\n<div class="node-header"><h2>Inline Code Child<\/h2><a class="parent-ref-link" href="(#[^"]+)">Parent Session<\/a>/.exec(
        html,
      );
    expect(inlineNodeMatch).not.toBeNull();
    const inlineId = inlineNodeMatch?.[1] ?? "";
    expect(inlineNodeMatch?.[2]).toBe(`#ref-${inlineId}`);
    expect(html).not.toContain('class="child-ref"');
    expect(html).not.toContain("Back to parent");
    expect(html).toContain(
      `</code><a class="child-ref-link" id="ref-${inlineId}" href="#node-${inlineId}">Inline Code Child</a>`,
    );

    // Overlap child also links inside step 4 (at 15:05, latest <= 15:07), not step 2 or step 5
    const overlapNodeMatch =
      /id="node-([0-9a-f]+)"[^>]*>\n<div class="node-header"><h2>Overlap Child<\/h2><a class="parent-ref-link" href="(#[^"]+)">Parent Session<\/a>/.exec(
        html,
      );
    expect(overlapNodeMatch).not.toBeNull();
    const overlapId = overlapNodeMatch?.[1] ?? "";
    expect(overlapNodeMatch?.[2]).toBe(`#ref-${overlapId}`);
    expect(html).toContain(
      `</code><a class="child-ref-link" id="ref-${overlapId}" href="#node-${overlapId}">Overlap Child</a>`,
    );

    // Step 5 (after side-chat) should not contain any child-ref links
    const step5 = /<article class="step step-agent" data-step-id="5">[\s\S]*?<\/article>/.exec(html)?.[0] ?? "";
    expect(step5).not.toContain("child-ref");

    // Existing link child does not produce nested <a> tags inside <a href="https://example.com/docs">
    const existingNodeMatch =
      /id="node-([0-9a-f]+)"[^>]*>\n<div class="node-header"><h2>Existing Link Child<\/h2><a class="parent-ref-link" href="(#[^"]+)">Parent Session<\/a>/.exec(
        html,
      );
    expect(existingNodeMatch).not.toBeNull();
    const existingId = existingNodeMatch?.[1] ?? "";
    expect(existingNodeMatch?.[2]).toBe(`#ref-${existingId}`);
    expect(html).toContain('<a href="https://example.com/docs" rel="noopener noreferrer">API docs</a>');
    expect(html).not.toMatch(/<a\b[^>]*>(?:(?!<\/a>).)*<a\b/s);

    // Unmatched child falls back to parent node id
    const unmatchedNodeMatch =
      /id="node-([0-9a-f]+)"[^>]*>\n<div class="node-header"><h2>Unmatched Child<\/h2><a class="parent-ref-link" href="(#[^"]+)">Parent Session<\/a>/.exec(
        html,
      );
    expect(unmatchedNodeMatch).not.toBeNull();
    expect(unmatchedNodeMatch?.[2]).toMatch(/^#node-/);
  });

  it("loads Mermaid conditionally only when a trajectory contains a Mermaid fenced block", () => {
    const traj: Trajectory = {
      schema_version: "ATIF-v1.8",
      session_id: "mermaid-root",
      trajectory_id: "mermaid-root",
      agent: { name: "cursor", version: "1" },
      extra: { atif_tools: { title: "Mermaid Session" } },
      steps: [
        { step_id: 1, source: "user", message: "Draw the flow" },
        {
          step_id: 2,
          source: "agent",
          message: "```Mermaid\nflowchart TB\n    A[Start] --> B[End]\n```",
        },
      ],
    };

    const html = trajectoryToHtml(traj, HTML_OPTS);
    expect(html).toContain('<pre><code class="language-mermaid">flowchart TB\n    A[Start] --&gt; B[End]</code></pre>');
    expect(html).toContain('<script defer src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>');
    expect(html).toContain('securityLevel: "strict"');
    expect(html).toContain("mermaid-diagram");
    expect(html.match(/<\/script>/gi)).toHaveLength(2);
  });
});
