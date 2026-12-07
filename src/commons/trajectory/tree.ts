import { createHash } from "node:crypto";

import type { Step, Trajectory } from "../atif/types.js";
import { isPlainObject } from "../atif/validate.js";

/** One session or selection-branch node in the normalized trajectory tree consumed by all exporters. */
export interface TrajectoryNode {
  id: string;
  kind: "session" | "branch";
  trajectoryId: string;
  title?: string;
  deeplink?: string;
  /** Opening quoted selection attached to this node, when it is a branch or non-root subagent. */
  quote?: string;
  /** `step_id` whose `extra.atif_tools.selection` populated `quote`, used to avoid rendering it twice. */
  quoteStepId?: number;
  steps: Step[];
  depth: number;
  firstTimestamp: string;
  parent?: TrajectoryNode;
  children: TrajectoryNode[];
}

/** Rendering flags that govern branch splitting and empty-node pruning in `buildTrajectoryTree`. */
export interface TreeOptions {
  includeTools: boolean;
  includeThinking: boolean;
  branches: boolean;
}

interface TrajectoryNodes {
  main: TrajectoryNode;
  nodes: TrajectoryNode[];
}

interface SubagentEntry {
  trajectory: Trajectory;
  key: string;
  containerParentKey: string;
}

/**
 * Build a node tree from a root trajectory and its embedded subagents (both flat and nested).
 * The parent is `extra.atif_tools.parent_trajectory_id` when that id names a different known trajectory.
 * Otherwise it is the trajectory whose tool result references this subagent, or the enclosing container trajectory.
 * The subagent attaches by its first user selection: the parent's main node when that node contains
 * it, otherwise the last branch node of that parent that contains it, otherwise the main node.
 * With branches enabled, a user step after the first that has a selection starts a branch node on that rule.
 * Non-root nodes that have no renderable steps for the active options and no remaining children are pruned.
 */
export function buildTrajectoryTree(root: Trajectory, options: TreeOptions): TrajectoryNode {
  const rootKey = trajectoryKey(root);
  const subEntries = collectSubagents(root, rootKey);
  const allSubs = subEntries.map((entry) => entry.trajectory);
  const byKey = new Map<string, TrajectoryNodes>();
  const rootNodes = buildSingleTrajectoryNodes(root, rootKey, true, options);
  byKey.set(rootKey, rootNodes);

  const builtSubs = subEntries.map((entry) => {
    const nodes = buildSingleTrajectoryNodes(entry.trajectory, entry.key, false, options);
    byKey.set(entry.key, nodes);
    return { entry, nodes };
  });

  const knownKeys = new Set(byKey.keys());
  for (const { entry, nodes } of builtSubs) {
    const parentKey = resolveParentKey(entry, root, allSubs, knownKeys);
    const parent = byKey.get(parentKey) ?? rootNodes;
    const target = chooseParent(parent.nodes, firstUserSelection(entry.trajectory)?.selection);
    nodes.main.parent = target;
    target.children.push(nodes.main);
  }

  pruneEmptyChildren(rootNodes.main, options);
  assignDepth(rootNodes.main, 0);
  return rootNodes.main;
}

/** Return all nodes in depth-first preorder starting at `root`. */
export function preorder(root: TrajectoryNode): TrajectoryNode[] {
  const ordered: TrajectoryNode[] = [];
  const visit = (node: TrajectoryNode): void => {
    ordered.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return ordered;
}

/** Stable node id for one trajectory. Sixteen hex characters from SHA-256. Branch nodes use a different hash. */
export function sessionNodeId(trajectoryId: string): string {
  return shortHash(`session|${trajectoryId}`);
}

export function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/** Display title for a session node, falling back to `Session <first-8-chars>` when untitled with a deeplink. */
export function nodeTitle(node: TrajectoryNode): string | undefined {
  if (node.kind === "branch") return undefined;
  return node.title ?? (node.deeplink ? `Session ${node.trajectoryId.slice(0, 8)}` : undefined);
}

/** Return the producer-neutral `extra.atif_tools` object when present and plain, or `undefined`. */
export function atifToolsBag(extra: Step["extra"]): Record<string, unknown> | undefined {
  if (!extra) return undefined;
  return isPlainObject(extra["atif_tools"]) ? extra["atif_tools"] : undefined;
}

export function stepSelection(step: Step): string | undefined {
  const selection = atifToolsBag(step.extra)?.["selection"];
  return typeof selection === "string" && selection.length > 0 ? selection : undefined;
}

export function messageText(step: Step): string {
  if (typeof step.message === "string") return step.message;
  return step.message.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** True when `step` produces visible output under `options` (used to prune empty subagent nodes). */
export function stepHasRenderableContent(step: Step, options: TreeOptions): boolean {
  if (step.source === "user") return true;
  if (options.includeThinking && step.reasoning_content?.trim()) return true;
  if (typeof step.message === "string") {
    if (step.message.trim().length > 0) return true;
  } else if (step.message.some((part) => part.type !== "text" || part.text.trim().length > 0)) {
    return true;
  }
  return options.includeTools && ((step.tool_calls?.length ?? 0) > 0 || (step.observation?.results.length ?? 0) > 0);
}

function collectSubagents(container: Trajectory, containerKey: string): SubagentEntry[] {
  const entries: SubagentEntry[] = [];
  const subs = container.subagent_trajectories ?? [];
  for (let i = 0; i < subs.length; i += 1) {
    const sub = subs[i];
    if (!sub) continue;
    const key = sub.trajectory_id ?? sub.session_id ?? `${containerKey}/sub-${i + 1}`;
    entries.push({ trajectory: sub, key, containerParentKey: containerKey });
    entries.push(...collectSubagents(sub, key));
  }
  return entries;
}

function buildSingleTrajectoryNodes(
  trajectory: Trajectory,
  key: string,
  isRoot: boolean,
  options: TreeOptions,
): TrajectoryNodes {
  const meta = atifToolsBag(trajectory.extra);
  const main: TrajectoryNode = {
    id: sessionNodeId(key),
    kind: "session",
    trajectoryId: key,
    steps: [],
    depth: 0,
    firstTimestamp: "",
    children: [],
  };
  if (typeof meta?.["title"] === "string" && meta["title"].length > 0) main.title = meta["title"];
  if (typeof meta?.["deeplink"] === "string" && meta["deeplink"].length > 0) main.deeplink = meta["deeplink"];

  const nodes = [main];
  let active = main;
  let branchIndex = 0;
  let seenUserStep = false;
  for (const step of trajectory.steps) {
    const selection = stepSelection(step);
    if (options.branches && seenUserStep && step.source === "user" && selection) {
      branchIndex += 1;
      const parent = chooseParent(nodes, selection);
      const branch: TrajectoryNode = {
        id: shortHash(`branch|${key}|${branchIndex}|${step.step_id}`),
        kind: "branch",
        trajectoryId: key,
        quote: selection,
        quoteStepId: step.step_id,
        steps: [],
        depth: 0,
        firstTimestamp: step.timestamp ?? "",
        parent,
        children: [],
      };
      parent.children.push(branch);
      nodes.push(branch);
      active = branch;
    }
    if (step.source === "user") seenUserStep = true;
    if (!active.firstTimestamp && step.timestamp) active.firstTimestamp = step.timestamp;
    active.steps.push(step);
  }

  if (!isRoot) {
    const opening = firstUserSelection(trajectory);
    if (opening) {
      main.quote = opening.selection;
      main.quoteStepId = opening.stepId;
    }
  }
  return { main, nodes };
}

function pruneEmptyChildren(node: TrajectoryNode, options: TreeOptions): void {
  node.children = node.children.filter((child) => {
    pruneEmptyChildren(child, options);
    return child.children.length > 0 || child.steps.some((step) => stepHasRenderableContent(step, options));
  });
}

function resolveParentKey(entry: SubagentEntry, root: Trajectory, subs: Trajectory[], knownKeys: Set<string>): string {
  const { trajectory: sub, key: ownKey, containerParentKey } = entry;
  const hinted = atifToolsBag(sub.extra)?.["parent_trajectory_id"];
  if (typeof hinted === "string" && hinted !== ownKey && knownKeys.has(hinted)) return hinted;

  if (sub.trajectory_id) {
    for (const candidate of [root, ...subs]) {
      if (candidate === sub) continue;
      for (const step of candidate.steps) {
        for (const result of step.observation?.results ?? []) {
          for (const ref of result.subagent_trajectory_ref ?? []) {
            if (ref.trajectory_id === sub.trajectory_id) return trajectoryKey(candidate);
          }
        }
      }
    }
  }
  return containerParentKey;
}

function chooseParent(nodes: TrajectoryNode[], selection: string | undefined): TrajectoryNode {
  const main = nodes[0];
  if (!main) throw new Error("node list is empty");
  if (!selection || nodes.length === 1) return main;
  if (nodeContainsSelection(main, selection)) return main;
  for (let index = nodes.length - 1; index >= 1; index -= 1) {
    const candidate = nodes[index];
    if (candidate && nodeContainsSelection(candidate, selection)) return candidate;
  }
  return main;
}

/** True when the node text contains the selection. The probe is the first 120 characters after whitespace is collapsed and case is folded. */
function nodeContainsSelection(node: TrajectoryNode, selection: string): boolean {
  const probe = normalize(selection).slice(0, 120);
  if (!probe) return false;
  const haystack = normalize(node.steps.map((step) => messageText(step)).join("\n"));
  return haystack.includes(probe);
}

function assignDepth(node: TrajectoryNode, depth: number): void {
  node.depth = depth;
  node.children.sort((a, b) => a.firstTimestamp.localeCompare(b.firstTimestamp) || a.id.localeCompare(b.id));
  for (const child of node.children) assignDepth(child, depth + 1);
}

function trajectoryKey(trajectory: Trajectory): string {
  return trajectory.trajectory_id ?? trajectory.session_id ?? "root";
}

function firstUserSelection(trajectory: Trajectory): { selection: string; stepId: number } | undefined {
  const step = trajectory.steps.find((candidate) => candidate.source === "user");
  if (!step) return undefined;
  const selection = stepSelection(step);
  return selection ? { selection, stepId: step.step_id } : undefined;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}
