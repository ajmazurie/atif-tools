import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

export interface Io {
  stdin: () => string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  isTTY: boolean;
}

export function defaultIo(): Io {
  return {
    stdin: () => readFileSync(0, "utf8"),
    stdout: (text) => {
      process.stdout.write(text);
    },
    stderr: (text) => {
      process.stderr.write(text);
    },
    isTTY: Boolean(process.stdin.isTTY),
  };
}

export function writeJson(io: Io, value: unknown, compact: boolean, outputPath?: string): void {
  const text = `${compact ? JSON.stringify(value) : JSON.stringify(value, null, 2)}\n`;
  if (!outputPath) {
    io.stdout(text);
    return;
  }
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, text);
}

export function isDirectRun(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return metaUrl === pathToFileURL(entry).href;
}
