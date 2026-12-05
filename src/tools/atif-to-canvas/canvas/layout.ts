import { createHash } from "node:crypto";

import type { Step, Trajectory } from "../../../commons/atif/types.js";
import { isPlainObject } from "../../../commons/atif/validate.js";
import type { CanvasOptions } from "./types.js";

export interface Card {
  id: string;
  kind: "session" | "branch";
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
 * The parent is `extra.cursor.parent_trajectory_id` when that id names a different known trajectory.
 * Otherwise it is the trajectory whose tool result references this subagent, or the root.
 * The subagent attaches by its first user selection: the parent's main card when that card contains
 * it, otherwise the last branch card of that parent that contains it, otherwise the main card.
 * With branches enabled, a user step after the first that has a selection starts a branch card on that rule.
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
  const cursor = cursorBag(trajectory.extra);
  const main: Card = {
    id: cardIdForSession(key),
    kind: "session",
    steps: [],
    depth: 0,
    firstTimestamp: "",
    children: [],
  };
  if (typeof cursor?.["title"] === "string" && cursor["title"].length > 0) main.title = cursor["title"];
  if (typeof cursor?.["deeplink"] === "string" && cursor["deeplink"].length > 0) main.deeplink = cursor["deeplink"];

  const cards = [main];
  let active = main;
  let branchIndex = 0;
  trajectory.steps.forEach((step, index) => {
    const selection = stepSelection(step);
    if (options.branches && index > 0 && step.source === "user" && selection) {
      branchIndex += 1;
      const parent = chooseParent(cards, selection);
      const branch: Card = {
        id: shortHash(`branch|${key}|${branchIndex}|${step.step_id}`),
        kind: "branch",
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
    if (!active.firstTimestamp && step.timestamp) active.firstTimestamp = step.timestamp;
    active.steps.push(step);
  });

  if (!isRoot) {
    const opening = firstUserSelection(trajectory);
    if (opening) main.quote = opening;
  }
  return { main, cards };
}

function resolveParentKey(sub: Trajectory, root: Trajectory, subs: Trajectory[]): string {
  const ownKey = trajectoryKey(sub);
  const hinted = cursorBag(sub.extra)?.["parent_trajectory_id"];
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
  const selection = cursorBag(step.extra)?.["selection"];
  return typeof selection === "string" && selection.length > 0 ? selection : undefined;
}

function cursorBag(extra: Step["extra"]): Record<string, unknown> | undefined {
  if (!extra) return undefined;
  return isPlainObject(extra["cursor"]) ? extra["cursor"] : undefined;
}

function messageText(step: Step): string {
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
