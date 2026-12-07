#!/usr/bin/env node
import { defaultIo, isDirectRun, runDocumentCli, type Io } from "../../commons/io.js";
import { trajectoryToHtml } from "./html/render.js";

const HELP = `atif-to-html — render an ATIF-v1.8 trajectory as a self-contained HTML file

Usage:
  atif-to-html [<input.json> | -] [-o <path>] [--timezone <iana>]
               [--include-tools] [--include-thinking]
               [--no-branches] [--no-deeplinks]

Omit the input, or pass -, to read stdin. The default write target is stdout.
Output is one standalone HTML5 file with inline CSS and minimal JavaScript.
Documents without mermaid code fences load no external assets; documents with
mermaid fences load Mermaid from jsDelivr and fall back to raw code offline.
The timezone defaults to the host zone, not to UTC. A user turn after the first
that carries a quoted selection starts a branch section unless --no-branches is
set. Title deeplinks are on unless --no-deeplinks is set. Tool text and
thinking are omitted unless requested.
`;

export function main(argv: string[], io: Io = defaultIo()): number {
  return runDocumentCli(argv, io, {
    name: "atif-to-html",
    help: HELP,
    render: trajectoryToHtml,
  });
}

if (isDirectRun(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
