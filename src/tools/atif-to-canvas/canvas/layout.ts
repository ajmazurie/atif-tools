import { createHash } from "node:crypto";

import type { Step, Trajectory } from "../../../commons/atif/types.js";
import { isPlainObject } from "../../../commons/atif/validate.js";
import type { CanvasOptions } from "./types.js";

export interface Card {
  id: string;
  kind: "session" | "branch";
  trajectoryId: string;
  title?: string;
  deeplink?: string;
  quote?: string;
  steps: Step[];
  depth: number;
  firstTimestamp: string;
  parent?: Card;
  children: Card[];
}

interface TrajectoryCards {
  main: Card;
  cards: Card[];
}

/**
 * Build a card tree from a root trajectory and its flat embedded subagents.
 * The parent is `extra.atif_tools.parent_trajectory_id` when that id names a different known trajectory.
 * Otherwise it is the trajectory whose tool result references this subagent, or the root.
 * The subagent attaches by its first user selection: the parent's main card when that card contains
 * it, otherwise the last branch card of that parent that contains it, otherwise the main card.
 * With branches enabled, a user step after the first that has a selection starts a branch card on that rule.
 * Non-root cards that have no renderable steps for the active options and no remaining children are pruned.
 */
export function buildCardTree(root: Trajectory, options: CanvasOptions): Card {
  const rootKey = trajectoryKey(root);
  const subs = root.subagent_trajectories ?? [];
  const byKey = new Map<string, TrajectoryCards>();
  const rootCards = buildTrajectoryCards(root, rootKey, true, options);
  byKey.set(rootKey, rootCards);
  const subCards = subs.map((sub) => {
    const cards = buildTrajectoryCards(sub, trajectoryKey(sub), false, options);
    byKey.set(trajectoryKey(sub), cards);
    return { sub, cards };
  });

  for (const { sub, cards } of subCards) {
    const parent = byKey.get(resolveParentKey(sub, root, subs)) ?? rootCards;
    const target = chooseParent(parent.cards, firstUserSelection(sub));
    cards.main.parent = target;
    target.children.push(cards.main);
  }

  pruneEmptyChildren(rootCards.main, options);
  assignDepth(rootCards.main, 0);
  return rootCards.main;
}

export function preorder(root: Card): Card[] {
  const ordered: Card[] = [];
  const visit = (card: Card): void => {
    ordered.push(card);
    for (const child of card.children) visit(child);
  };
  visit(root);
  return ordered;
}

/** Stable canvas node id for one trajectory. Sixteen hex characters from SHA-256. Branch cards use a different hash. */
export function cardIdForSession(trajectoryId: string): string {
  return shortHash(`session|${trajectoryId}`);
}

function buildTrajectoryCards(
  trajectory: Trajectory,
  key: string,
  isRoot: boolean,
  options: CanvasOptions,
): TrajectoryCards {
  const meta = atifToolsBag(trajectory.extra);
  const main: Card = {
    id: cardIdForSession(key),
    kind: "session",
    trajectoryId: key,
    steps: [],
    depth: 0,
    firstTimestamp: "",
    children: [],
  };
  if (typeof meta?.["title"] === "string" && meta["title"].length > 0) main.title = meta["title"];
  if (typeof meta?.["deeplink"] === "string" && meta["deeplink"].length > 0) main.deeplink = meta["deeplink"];

  const cards = [main];
  let active = main;
  let branchIndex = 0;
  let seenUserStep = false;
  for (const step of trajectory.steps) {
    const selection = stepSelection(step);
    if (options.branches && seenUserStep && step.source === "user" && selection) {
      branchIndex += 1;
      const parent = chooseParent(cards, selection);
      const branch: Card = {
        id: shortHash(`branch|${key}|${branchIndex}|${step.step_id}`),
        kind: "branch",
        trajectoryId: key,
        quote: selection,
        steps: [],
        depth: 0,
        firstTimestamp: step.timestamp ?? "",
        parent,
        children: [],
      };
      parent.children.push(branch);
      cards.push(branch);
      active = branch;
    }
    if (step.source === "user") seenUserStep = true;
    if (!active.firstTimestamp && step.timestamp) active.firstTimestamp = step.timestamp;
    active.steps.push(step);
  }

  if (!isRoot) {
    const opening = firstUserSelection(trajectory);
    if (opening) main.quote = opening;
  }
  return { main, cards };
}

function stepHasRenderableContent(step: Step, options: CanvasOptions): boolean {
  if (step.source === "user") return true;
  if (options.includeThinking && step.reasoning_content?.trim()) return true;
  if (typeof step.message === "string") {
    if (step.message.trim().length > 0) return true;
  } else if (step.message.some((part) => part.type !== "text" || part.text.trim().length > 0)) {
    return true;
  }
  return options.includeTools && (step.tool_calls?.length ?? 0) > 0;
}

function pruneEmptyChildren(card: Card, options: CanvasOptions): void {
  card.children = card.children.filter((child) => {
    pruneEmptyChildren(child, options);
    return child.children.length > 0 || child.steps.some((step) => stepHasRenderableContent(step, options));
  });
}

function resolveParentKey(sub: Trajectory, root: Trajectory, subs: Trajectory[]): string {
  const ownKey = trajectoryKey(sub);
  const hinted = atifToolsBag(sub.extra)?.["parent_trajectory_id"];
  const known = new Set([trajectoryKey(root), ...subs.map((item) => trajectoryKey(item))]);
  if (typeof hinted === "string" && hinted !== ownKey && known.has(hinted)) return hinted;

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
  return trajectoryKey(root);
}

function chooseParent(cards: Card[], selection: string | undefined): Card {
  const main = cards[0];
  if (!main) throw new Error("card list is empty");
  if (!selection || cards.length === 1) return main;
  if (cardContainsSelection(main, selection)) return main;
  for (let index = cards.length - 1; index >= 1; index -= 1) {
    const candidate = cards[index];
    if (candidate && cardContainsSelection(candidate, selection)) return candidate;
  }
  return main;
}

/** True when the card text contains the selection. The probe is the first 120 characters after whitespace is collapsed and case is folded. */
function cardContainsSelection(card: Card, selection: string): boolean {
  const probe = normalize(selection).slice(0, 120);
  if (!probe) return false;
  const haystack = normalize(card.steps.map((step) => messageText(step)).join("\n"));
  return haystack.includes(probe);
}

function assignDepth(card: Card, depth: number): void {
  card.depth = depth;
  card.children.sort((a, b) => a.firstTimestamp.localeCompare(b.firstTimestamp) || a.id.localeCompare(b.id));
  for (const child of card.children) assignDepth(child, depth + 1);
}

function trajectoryKey(trajectory: Trajectory): string {
  return trajectory.trajectory_id ?? trajectory.session_id ?? "root";
}

function firstUserSelection(trajectory: Trajectory): string | undefined {
  const step = trajectory.steps.find((candidate) => candidate.source === "user");
  return step ? stepSelection(step) : undefined;
}

function stepSelection(step: Step): string | undefined {
  const selection = atifToolsBag(step.extra)?.["selection"];
  return typeof selection === "string" && selection.length > 0 ? selection : undefined;
}

/** Display title for a session card, falling back to `Session <first-8-chars>` when untitled with a deeplink. */
export function cardTitle(card: Card): string | undefined {
  if (card.kind === "branch") return undefined;
  return card.title ?? (card.deeplink ? `Session ${card.trajectoryId.slice(0, 8)}` : undefined);
}

export function atifToolsBag(extra: Step["extra"]): Record<string, unknown> | undefined {
  if (!extra) return undefined;
  return isPlainObject(extra["atif_tools"]) ? extra["atif_tools"] : undefined;
}

export function messageText(step: Step): string {
  if (typeof step.message === "string") return step.message;
  return step.message.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

export function edgeId(parentId: string, childId: string): string {
  return shortHash(`edge|${parentId}|${childId}`);
}
