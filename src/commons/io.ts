import { existsSync, mkdirSync, readFileSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isatty } from "node:tty";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import type { Trajectory } from "./atif/types.js";
import { validateTrajectory } from "./atif/validate.js";
import { ToolError } from "./errors.js";
import { parseTimeZone, type DocumentOptions } from "./trajectory/format.js";

/** Injectable CLI I/O streams used by all tool entrypoints and tests. */
export interface Io {
  stdin: () => string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  isTTY: boolean;
}

const WAIT_ARRAY = new Int32Array(new SharedArrayBuffer(4));

/**
 * Read stdin to EOF synchronously without failing with `EAGAIN` on piped inputs larger than the
 * 64 KiB OS pipe buffer. Using `isatty(0)` instead of `process.stdin.isTTY` avoids initializing
 * `process.stdin` (which sets `O_NONBLOCK` on fd 0), and the `EAGAIN` retry handles callers that
 * pass an already non-blocking fd 0.
 */
function readStdinSync(): string {
  const chunks: Buffer[] = [];
  const buffer = Buffer.allocUnsafe(65536);
  for (;;) {
    try {
      const bytes = readSync(0, buffer, 0, buffer.length, null);
      if (bytes === 0) break;
      chunks.push(Buffer.from(buffer.subarray(0, bytes)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EAGAIN") {
        Atomics.wait(WAIT_ARRAY, 0, 0, 1);
        continue;
      }
      throw error;
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function defaultIo(): Io {
  return {
    stdin: readStdinSync,
    stdout: (text) => {
      process.stdout.write(text);
    },
    stderr: (text) => {
      process.stderr.write(text);
    },
    isTTY: isatty(0),
  };
}

/** Serialize `value` as formatted or compact JSON with a trailing newline to `outputPath` or stdout. */
export function writeJson(io: Io, value: unknown, compact: boolean, outputPath?: string): void {
  const text = `${compact ? JSON.stringify(value) : JSON.stringify(value, null, 2)}\n`;
  writeText(io, text, outputPath);
}

/** Write UTF-8 text to stdout, or to `outputPath` after creating any missing parent directories. */
export function writeText(io: Io, text: string, outputPath?: string): void {
  if (!outputPath) {
    io.stdout(text);
    return;
  }
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, text);
}

/**
 * Read, parse, and validate one ATIF-v1.8 JSON trajectory from a file path or stdin (`-` or omitted when piped).
 * Throws `ToolError(1, ...)` for missing files, TTY stdin without `-`, or malformed JSON, and
 * `ToolError(4, ...)` when the document fails ATIF-v1.8 schema validation.
 */
export function readAtifInput(positional: string | undefined, io: Io, helpText: string): Trajectory {
  let text: string;
  if (positional === undefined || positional === "-") {
    if (positional === undefined && io.isTTY) {
      throw new ToolError(1, `pass an ATIF JSON file, or - to read stdin\n\n${helpText}`);
    }
    text = io.stdin();
  } else {
    if (!existsSync(positional)) throw new ToolError(1, `input not found: ${positional}`);
    text = readFileSync(positional, "utf8");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ToolError(1, `invalid JSON: ${detail}`);
  }
  const errors = validateTrajectory(parsed);
  if (errors.length > 0) throw new ToolError(4, errors.join("\n"));
  return parsed as Trajectory;
}

/** Extract a string flag value from `parseArgs` results, returning `undefined` for booleans or missing flags. */
export function stringOption(value: string | boolean | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Run a CLI entrypoint function, reporting `ToolError` and unexpected errors to stderr and returning the exit code. */
export function runCli(action: () => void, io: Io): number {
  try {
    action();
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

/** Shared CLI runner for single-document ATIF exporters (`atif-to-md` and `atif-to-html`). */
export function runDocumentCli(
  argv: string[],
  io: Io,
  config: {
    name: string;
    help: string;
    render: (trajectory: Trajectory, options: DocumentOptions) => string;
  },
): number {
  return runCli(() => {
    let parsed: { values: Record<string, string | boolean | undefined>; positionals: string[] };
    try {
      parsed = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: {
          help: { type: "boolean", short: "h" },
          output: { type: "string", short: "o" },
          timezone: { type: "string" },
          "include-tools": { type: "boolean" },
          "include-thinking": { type: "boolean" },
          "no-branches": { type: "boolean" },
          "no-deeplinks": { type: "boolean" },
        },
      });
    } catch (error) {
      throw new ToolError(1, error instanceof Error ? error.message : String(error));
    }

    const { values, positionals } = parsed;
    if (values["help"] === true) {
      io.stdout(config.help);
      return;
    }
    if (positionals.length > 1) throw new ToolError(1, `${config.name} accepts one input path\n\n${config.help}`);
    const trajectory = readAtifInput(positionals[0], io, config.help);
    const inputPath = positionals[0] && positionals[0] !== "-" ? positionals[0] : undefined;
    const outputPath = stringOption(values["output"]);
    const options: DocumentOptions = {
      timeZone: parseTimeZone(stringOption(values["timezone"])),
      includeTools: values["include-tools"] === true,
      includeThinking: values["include-thinking"] === true,
      branches: values["no-branches"] !== true,
      deeplinks: values["no-deeplinks"] !== true,
      ...(inputPath || outputPath
        ? {
            mediaBaseDir: inputPath ? dirname(resolve(inputPath)) : process.cwd(),
            outputBaseDir: outputPath ? dirname(resolve(outputPath)) : process.cwd(),
          }
        : {}),
    };
    writeText(io, config.render(trajectory, options), outputPath);
  }, io);
}

/** True when this module is the CLI entrypoint, resolving symlinks on both paths. */
export function isDirectRun(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(entry);
  } catch {
    return fileURLToPath(metaUrl) === entry;
  }
}
