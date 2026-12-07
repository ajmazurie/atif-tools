import { isAbsolute, relative, resolve } from "node:path";

import type { FinalMetrics, Metrics } from "../atif/types.js";
import { ToolError } from "../errors.js";
import { nodeTitle, type TrajectoryNode } from "./tree.js";

/** Host zone, or UTC when the host does not name one. */
export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
}

export function parseTimeZone(raw: string | undefined, fallback: string = hostTimeZone()): string {
  const zone = raw ?? fallback;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(0);
  } catch {
    throw new ToolError(1, `--timezone is not a valid IANA timezone: ${zone}`);
  }
  return zone;
}

/** Format an ISO timestamp as `Jan 2, 3:04 PM` in `timeZone`. An invalid time or zone yields an empty string. */
export function formatTurnTimestamp(iso: string | undefined, timeZone: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).formatToParts(date);
  } catch {
    return "";
  }
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? "";
  const month = get("month");
  const day = get("day");
  const hour = get("hour");
  const minute = get("minute");
  const period = get("dayPeriod").toUpperCase();
  if (!month || !day || !hour || !minute || !period) return "";
  return `${month} ${day}, ${hour}:${minute} ${period}`;
}

export function escapeMarkdownLinkLabel(label: string): string {
  return label.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

export function formatSessionLabel(
  node: TrajectoryNode,
  includeDeeplinks: boolean,
): { label: string; href?: string } | undefined {
  const label = nodeTitle(node);
  if (!label) return undefined;
  if (includeDeeplinks && node.deeplink) {
    return { label, href: node.deeplink };
  }
  return { label };
}

export function formatMetricsSummary(metrics: FinalMetrics | Metrics | undefined): string | undefined {
  if (!metrics) return undefined;
  const parts: string[] = [];
  if ("total_steps" in metrics && typeof metrics.total_steps === "number") {
    parts.push(`${metrics.total_steps.toLocaleString("en-US")} steps`);
  }
  const prompt =
    "total_prompt_tokens" in metrics
      ? metrics.total_prompt_tokens
      : "prompt_tokens" in metrics
        ? metrics.prompt_tokens
        : undefined;
  const completion =
    "total_completion_tokens" in metrics
      ? metrics.total_completion_tokens
      : "completion_tokens" in metrics
        ? metrics.completion_tokens
        : undefined;
  const cached =
    "total_cached_tokens" in metrics
      ? metrics.total_cached_tokens
      : "cached_tokens" in metrics
        ? metrics.cached_tokens
        : undefined;
  const cost =
    "total_cost_usd" in metrics ? metrics.total_cost_usd : "cost_usd" in metrics ? metrics.cost_usd : undefined;

  if (typeof prompt === "number") parts.push(`${prompt.toLocaleString("en-US")} prompt tokens`);
  if (typeof completion === "number") parts.push(`${completion.toLocaleString("en-US")} completion tokens`);
  if (typeof cached === "number") parts.push(`${cached.toLocaleString("en-US")} cached tokens`);
  if (typeof cost === "number") parts.push(`$${cost.toFixed(4)}`);
  return parts.length > 0 ? parts.join(", ") : undefined;
}

/**
 * Rebase a local relative media path from `mediaBaseDir` (the ATIF input directory)
 * to `outputBaseDir` (the rendered file's directory). Absolute paths, fragments, and
 * scheme-bearing URLs are returned unchanged.
 */
export function rebaseMediaPath(rawPath: string, mediaBaseDir?: string, outputBaseDir?: string): string {
  if (!mediaBaseDir || !outputBaseDir) return rawPath;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//") || trimmed.startsWith("\\")) return rawPath;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return rawPath;
  if (isAbsolute(trimmed)) return rawPath;
  const resolved = resolve(mediaBaseDir, trimmed);
  const rel = relative(outputBaseDir, resolved).replace(/\\/g, "/");
  return rel || ".";
}

/** Strip leading and trailing blank lines while preserving indentation on the first non-empty line. */
export function trimOuterBlankLines(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n");
  return normalized.replace(/^(?:[ \t]*\n)+/, "").replace(/(?:\n[ \t]*)+$/, "");
}
