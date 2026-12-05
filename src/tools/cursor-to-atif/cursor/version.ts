import { readFileSync } from "node:fs";

import { isPlainObject } from "../../../commons/atif/validate.js";

const CANDIDATES = [
  "/Applications/Cursor.app/Contents/Resources/app/package.json",
  "/usr/share/cursor/resources/app/package.json",
  "/opt/cursor/resources/app/package.json",
];

export function detectCursorVersion(): string {
  for (const path of CANDIDATES) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
      if (isPlainObject(parsed) && typeof parsed["version"] === "string" && parsed["version"].length > 0) {
        return parsed["version"];
      }
    } catch {
      // Try the next install location.
    }
  }
  return "unknown";
}
