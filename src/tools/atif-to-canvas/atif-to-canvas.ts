#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import type { Trajectory } from "../../commons/atif/types.js";
import { validateTrajectory } from "../../commons/atif/validate.js";
import { ToolError } from "../../commons/errors.js";
import { defaultIo, isDirectRun, writeJson, type Io } from "../../commons/io.js";
import { inspectTrajectory } from "./canvas/inspect.js";
import { trajectoryToCanvas } from "./canvas/render.js";
import { DEFAULT_CANVAS_OPTIONS, type CanvasOptions } from "./canvas/types.js";

const HELP = `atif-to-canvas — render an ATIF-v1.8 trajectory as JSON Canvas 1.0

Usage:
  atif-to-canvas [<input.json> | -] [-o <path>] [--inspect] [--width <px>]
                 [--gap <px>] [--depth-step <px>] [--height <px>]
                 [--color <color>] [--user-style callout|heading|blockquote]
                 [--timezone <iana>] [--include-tools] [--include-thinking]
                 [--no-branches] [--no-deeplinks] [--compact]

Omit the input, or pass -, to read stdin. The default write target is stdout.
Pass --inspect to emit a JSON card-tree summary and structural warnings instead
of a canvas file. Nodes default to 740 by 480, with a 120px gap and a 260px step
between rows. The default color is #cccccc. Pass --color none to omit it. User
turns default to the center note callout. The timezone defaults to the host zone,
not to UTC. A user turn after the first that carries a quoted selection starts a
branch card unless --no-branches is set. Title deeplinks are on unless
--no-deeplinks is set. Tool text and thinking are omitted unless requested.
--compact writes one line.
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
  if (positionals.length > 1) throw new ToolError(1, "atif-to-canvas accepts one input path\n\n" + HELP);
  const text = readInput(positionals[0], io);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ToolError(1, `invalid JSON: ${detail}`);
  }
  const errors = validateTrajectory(parsed);
  if (errors.length > 0) throw new ToolError(4, errors.join("\n"));
  const options = canvasOptions(values);
  if (values["inspect"] === true) {
    const summary = inspectTrajectory(parsed as Trajectory, options);
    writeJson(io, summary, values["compact"] === true, stringOption(values["output"]));
    return;
  }
  const canvas = trajectoryToCanvas(parsed as Trajectory, options);
  writeJson(io, canvas, values["compact"] === true, stringOption(values["output"]));
}

function canvasOptions(values: Record<string, string | boolean | undefined>): CanvasOptions {
  const color = parseColor(stringOption(values["color"]));
  return {
    width: parsePx("width", stringOption(values["width"]), DEFAULT_CANVAS_OPTIONS.width, false),
    gap: parsePx("gap", stringOption(values["gap"]), DEFAULT_CANVAS_OPTIONS.gap, true),
    depthStep: parsePx("depth-step", stringOption(values["depth-step"]), DEFAULT_CANVAS_OPTIONS.depthStep, false),
    height: parsePx("height", stringOption(values["height"]), DEFAULT_CANVAS_OPTIONS.height, false),
    ...(color ? { color } : {}),
    userStyle: parseUserStyle(stringOption(values["user-style"])),
    timeZone: parseTimeZone(stringOption(values["timezone"])),
    includeTools: values["include-tools"] === true,
    includeThinking: values["include-thinking"] === true,
    branches: values["no-branches"] !== true,
    deeplinks: values["no-deeplinks"] !== true,
  };
}

function readInput(positional: string | undefined, io: Io): string {
  if (positional === undefined || positional === "-") {
    if (positional === undefined && io.isTTY) {
      throw new ToolError(1, "pass an ATIF JSON file, or - to read stdin\n\n" + HELP);
    }
    return io.stdin();
  }
  if (!existsSync(positional)) throw new ToolError(1, `input not found: ${positional}`);
  return readFileSync(positional, "utf8");
}

function parse(argv: string[]): { values: Record<string, string | boolean | undefined>; positionals: string[] } {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: "boolean", short: "h" },
        output: { type: "string", short: "o" },
        inspect: { type: "boolean" },
        width: { type: "string" },
        gap: { type: "string" },
        "depth-step": { type: "string" },
        height: { type: "string" },
        color: { type: "string" },
        "user-style": { type: "string" },
        timezone: { type: "string" },
        "include-tools": { type: "boolean" },
        "include-thinking": { type: "boolean" },
        "no-branches": { type: "boolean" },
        "no-deeplinks": { type: "boolean" },
        compact: { type: "boolean" },
      },
    });
  } catch (error) {
    throw new ToolError(1, error instanceof Error ? error.message : String(error));
  }
}

function stringOption(value: string | boolean | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parsePx(name: string, raw: string | undefined, fallback: number, allowZero: boolean): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new ToolError(1, `--${name} must be an integer`);
  const value = Number(raw);
  if (allowZero ? value < 0 : value < 1) {
    throw new ToolError(1, allowZero ? `--${name} must be zero or greater` : `--${name} must be a positive integer`);
  }
  return value;
}

function parseColor(raw: string | undefined): string | undefined {
  if (raw === undefined) return DEFAULT_CANVAS_OPTIONS.color;
  if (raw === "none") return undefined;
  if (!/^(?:#[0-9A-Fa-f]{6}|[1-6])$/.test(raw)) {
    throw new ToolError(1, '--color must be a 6-digit hex color, a preset from "1" to "6", or "none"');
  }
  return raw;
}

function parseUserStyle(raw: string | undefined): CanvasOptions["userStyle"] {
  if (raw === undefined) return "callout";
  if (raw === "callout" || raw === "heading" || raw === "blockquote") return raw;
  throw new ToolError(1, "--user-style must be callout, heading, or blockquote");
}

function parseTimeZone(raw: string | undefined): string {
  const zone = raw ?? DEFAULT_CANVAS_OPTIONS.timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(0);
  } catch {
    throw new ToolError(1, `--timezone is not a valid IANA timezone: ${zone}`);
  }
  return zone;
}

// Set exitCode rather than calling process.exit() so Node drains piped stdout beyond the 64 KiB pipe buffer.
if (isDirectRun(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
