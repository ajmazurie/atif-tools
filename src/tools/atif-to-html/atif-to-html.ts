#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import { ToolError } from "../../commons/errors.js";
import { defaultIo, isDirectRun, readAtifInput, writeText, type Io } from "../../commons/io.js";
import { parseTimeZone } from "../../commons/trajectory/format.js";
import { trajectoryToHtml } from "./html/render.js";
import { DEFAULT_HTML_OPTIONS, type HtmlOptions } from "./html/types.js";

const HELP = `atif-to-html — render an ATIF-v1.8 trajectory as a self-contained HTML file

Usage:
  atif-to-html [<input.json> | -] [-o <path>] [--timezone <iana>]
               [--include-tools] [--include-thinking]
               [--no-branches] [--no-deeplinks]

Omit the input, or pass -, to read stdin. The default write target is stdout.
Output is one standalone HTML5 file with inline CSS and minimal JavaScript,
with no external assets or frameworks. The timezone defaults to the host zone,
not to UTC. A user turn after the first that carries a quoted selection starts
a branch section unless --no-branches is set. Title deeplinks are on unless
--no-deeplinks is set. Tool text and thinking are omitted unless requested.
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
  if (positionals.length > 1) throw new ToolError(1, `atif-to-html accepts one input path\n\n${HELP}`);
  const trajectory = readAtifInput(positionals[0], io, HELP);
  const inputPath = positionals[0] && positionals[0] !== "-" ? positionals[0] : undefined;
  const outputPath = stringOption(values["output"]);
  const options: HtmlOptions = {
    timeZone: parseTimeZone(stringOption(values["timezone"]), DEFAULT_HTML_OPTIONS.timeZone),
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
  const html = trajectoryToHtml(trajectory, options);
  writeText(io, html, outputPath);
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
}

function stringOption(value: string | boolean | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

if (isDirectRun(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
