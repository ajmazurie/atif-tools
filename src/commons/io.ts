import { mkdirSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isatty } from "node:tty";
import { fileURLToPath } from "node:url";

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

export function writeJson(io: Io, value: unknown, compact: boolean, outputPath?: string): void {
  const text = `${compact ? JSON.stringify(value) : JSON.stringify(value, null, 2)}\n`;
  if (!outputPath) {
    io.stdout(text);
    return;
  }
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, text);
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
