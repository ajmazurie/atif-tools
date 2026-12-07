#!/usr/bin/env node
import { parseArgs } from "node:util";

import { validateTrajectory } from "../../commons/atif/validate.js";
import { ToolError } from "../../commons/errors.js";
import { defaultIo, isDirectRun, writeJson, type Io } from "../../commons/io.js";
import { defaultDbPath, openReadOnly } from "./cursor/db.js";
import {
  buildTree,
  exportTrajectory,
  listSessions,
  parseSessionId,
  type SessionSummary,
  type TreeNode,
} from "./cursor/extract.js";
import { detectCursorVersion } from "./cursor/version.js";

const HELP = `cursor-to-atif — read Cursor state.vscdb and emit ATIF-v1.8

Usage:
  cursor-to-atif list [--db <path>] [--workspace <substring>] [--include-archived]
                      [--include-subagents] [--limit <n>] [--json]
  cursor-to-atif tree <session-uuid> [--db <path>] [--include-subagents] [--json]
  cursor-to-atif export <session-uuid> [--db <path>] [-o <path>] [--no-tools]
                      [--no-thinking] [--no-children] [--include-subagents]
                      [--compact] [--no-validate]

list writes a text table and stops at 25 rows unless --limit is set.
tree writes an indented outline. Pass --json for a JSON array or a JSON tree.
Archived composers and subagents stay out of list unless the matching flag is set.

tree and export include side-chats. --include-subagents adds other subagent types.
--no-children skips both. Tools are included unless --no-tools is set, and thinking
is included unless --no-thinking is set. export writes indented ATIF-v1.8 JSON to -o
or stdout. --compact writes one line. Validation runs unless --no-validate is set.
Diagnostics go to stderr.
`;

export function main(argv: string[], io: Io = defaultIo()): number {
  try {
    run(argv, io);
    return 0;
  } catch (error) {
    if (error instanceof ToolError) {
      io.stderr(`error: ${error.message}\n`);
      return error.exitCode;
    }
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`error: ${message}\n`);
    return 1;
  }
}

function run(argv: string[], io: Io): void {
  const { values, positionals } = parse(argv);
  if (values["help"] === true) {
    io.stdout(HELP);
    return;
  }
  const command = positionals[0];
  if (!command) throw new ToolError(1, "choose list, tree, or export\n\n" + HELP);
  if (command === "list") {
    if (positionals.length !== 1) throw new ToolError(1, "list does not take a session id");
    const db = openReadOnly(stringOption(values["db"]) ?? defaultDbPath());
    try {
      const workspace = stringOption(values["workspace"]);
      const rows = listSessions(db, {
        ...(workspace ? { workspace } : {}),
        includeArchived: values["include-archived"] === true,
        includeSubagents: values["include-subagents"] === true,
        limit: parseLimit(stringOption(values["limit"])),
      });
      if (values["json"] === true) writeJson(io, rows, false);
      else io.stdout(formatList(rows));
    } finally {
      db.close();
    }
    return;
  }

  if (command !== "tree" && command !== "export") {
    throw new ToolError(1, `unknown command ${JSON.stringify(command)}\n\n${HELP}`);
  }
  const session = positionals[1];
  if (!session || positionals.length !== 2) throw new ToolError(1, `${command} requires a session UUID`);
  parseSessionId(session);
  const options = {
    includeTools: values["no-tools"] !== true,
    includeThinking: values["no-thinking"] !== true,
    includeSubagents: values["include-subagents"] === true,
    includeChildren: values["no-children"] !== true,
    cursorVersion: detectCursorVersion(),
  };
  const db = openReadOnly(stringOption(values["db"]) ?? defaultDbPath());
  try {
    if (command === "tree") {
      const tree = buildTree(db, session, options);
      if (values["json"] === true) writeJson(io, tree, false);
      else io.stdout(formatTree(tree));
      return;
    }
    const trajectory = exportTrajectory(db, session, options);
    if (values["no-validate"] !== true) {
      const errors = validateTrajectory(trajectory);
      if (errors.length > 0) throw new ToolError(4, errors.join("\n"));
    }
    writeJson(io, trajectory, values["compact"] === true, stringOption(values["output"]));
  } finally {
    db.close();
  }
}

function parse(argv: string[]): { values: Record<string, string | boolean | undefined>; positionals: string[] } {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: "boolean", short: "h" },
        db: { type: "string" },
        workspace: { type: "string" },
        "include-archived": { type: "boolean" },
        "include-subagents": { type: "boolean" },
        limit: { type: "string" },
        json: { type: "boolean" },
        output: { type: "string", short: "o" },
        "no-tools": { type: "boolean" },
        "no-thinking": { type: "boolean" },
        "no-children": { type: "boolean" },
        compact: { type: "boolean" },
        "no-validate": { type: "boolean" },
      },
    });
  } catch (error) {
    throw new ToolError(1, error instanceof Error ? error.message : String(error));
  }
}

function stringOption(value: string | boolean | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return 25;
  if (!/^\d+$/.test(raw)) throw new ToolError(1, "--limit must be a non-negative integer");
  return Number(raw);
}

function formatList(rows: SessionSummary[]): string {
  if (rows.length === 0) return "No sessions.\n";
  const lines = ["ID                                    UPDATED                    TYPE        ARCHIVED  TITLE"];
  for (const row of rows) {
    lines.push(
      [
        row.composerId.padEnd(37),
        (row.updatedAt ?? "").padEnd(26),
        (row.subagentType ?? "root").padEnd(11),
        (row.isArchived ? "yes" : "no").padEnd(9),
        row.title ?? "",
      ].join(" "),
    );
  }
  return `${lines.join("\n")}\n`;
}

function formatTree(node: TreeNode, depth = 0): string {
  const title = node.title ?? "";
  const type = node.subagentType ?? "root";
  let text = `${"  ".repeat(depth)}${node.composerId}  ${type}  ${node.turnCount} turns  ${title}\n`;
  for (const child of node.children) text += formatTree(child, depth + 1);
  return text;
}

// Set exitCode rather than calling process.exit() so Node drains piped stdout beyond the 64 KiB pipe buffer.
if (isDirectRun(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
