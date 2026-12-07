#!/usr/bin/env node
import { defaultIo, isDirectRun, runDocumentCli, type Io } from "../../commons/io.js";
import { trajectoryToMarkdown } from "./markdown/render.js";

const HELP = `atif-to-md — render an ATIF-v1.8 trajectory as pure Markdown

Usage:
  atif-to-md [<input.json> | -] [-o <path>] [--timezone <iana>]
             [--include-tools] [--include-thinking]
             [--no-branches] [--no-deeplinks]

Omit the input, or pass -, to read stdin. The default write target is stdout.
Output is pure Markdown with no raw HTML tags, no YAML frontmatter, and no
viewer-specific callout syntax. The timezone defaults to the host zone, not to
UTC. A user turn after the first that carries a quoted selection starts a
branch section unless --no-branches is set. Title deeplinks are on unless
--no-deeplinks is set. Tool text and thinking are omitted unless requested.
`;

export function main(argv: string[], io: Io = defaultIo()): number {
  return runDocumentCli(argv, io, {
    name: "atif-to-md",
    help: HELP,
    render: trajectoryToMarkdown,
  });
}

if (isDirectRun(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
