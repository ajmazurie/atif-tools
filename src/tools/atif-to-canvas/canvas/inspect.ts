import type { Trajectory } from "../../../commons/atif/types.js";
import { formatTurnTimestamp } from "../../../commons/trajectory/format.js";
import {
  atifToolsBag,
  buildTrajectoryTree,
  messageText,
  nodeTitle,
  preorder,
  type TrajectoryNode,
} from "../../../commons/trajectory/tree.js";
import type { CanvasOptions } from "./types.js";

export interface CardInspection {
  index: number;
  id: string;
  kind: "session" | "branch";
  depth: number;
  trajectoryId: string;
  title?: string;
  userTurnCount: number;
  stepIds: number[];
  quote?: string;
}

export interface InspectWarning {
  cardIndex: number;
  cardId: string;
  trajectoryId: string;
  stepId: number;
  timestamp: string;
  kind: "consecutive_agent_steps" | "embedded_visualization";
  detail: string;
  snippet: string;
  src?: string;
}

export interface CanvasInspection {
  rootTrajectoryId: string;
  rootTitle: string;
  cardCount: number;
  edgeCount: number;
  sessionCardCount: number;
  branchCardCount: number;
  depths: Record<string, number>;
  cards: CardInspection[];
  warnings: InspectWarning[];
}

/**
 * Inspect the card tree `trajectoryToCanvas` would emit, reporting counts, per-card
 * step mappings, and structural warnings without running prose heuristics.
 */
export function inspectTrajectory(trajectory: Trajectory, options: CanvasOptions): CanvasInspection {
  const cards = preorder(buildTrajectoryTree(trajectory, options));
  const depthCounts = new Map<number, number>();
  let sessionCardCount = 0;

  const cardSummaries: CardInspection[] = cards.map((card, index) => {
    depthCounts.set(card.depth, (depthCounts.get(card.depth) ?? 0) + 1);
    if (card.kind === "session") sessionCardCount += 1;
    const summary: CardInspection = {
      index,
      id: card.id,
      kind: card.kind,
      depth: card.depth,
      trajectoryId: card.trajectoryId,
      userTurnCount: card.steps.filter((step) => step.source === "user").length,
      stepIds: card.steps.map((step) => step.step_id),
    };
    const title = nodeTitle(card);
    if (title) summary.title = title;
    if (card.quote) summary.quote = card.quote.slice(0, 100);
    return summary;
  });

  const depths: Record<string, number> = {};
  for (const depth of [...depthCounts.keys()].sort((a, b) => a - b)) {
    const count = depthCounts.get(depth);
    if (count !== undefined) depths[String(depth)] = count;
  }

  const warnings: InspectWarning[] = [];
  cards.forEach((card, cardIndex) => {
    collectCardWarnings(card, cardIndex, options.timeZone, warnings);
  });

  const root = cards[0];
  return {
    rootTrajectoryId: root?.trajectoryId ?? trajectory.trajectory_id ?? trajectory.session_id ?? "root",
    rootTitle: root ? (nodeTitle(root) ?? "") : "",
    cardCount: cards.length,
    edgeCount: Math.max(0, cards.length - 1),
    sessionCardCount,
    branchCardCount: cards.length - sessionCardCount,
    depths,
    cards: cardSummaries,
    warnings,
  };
}

function collectCardWarnings(
  card: TrajectoryNode,
  cardIndex: number,
  timeZone: string,
  warnings: InspectWarning[],
): void {
  let prevWasVisibleAgent = false;
  let prevStepHadTool = false;

  for (const step of card.steps) {
    if (step.source === "user") {
      prevWasVisibleAgent = false;
      prevStepHadTool = false;
      continue;
    }
    if (step.source !== "agent") continue;

    const text = messageText(step).trim();
    const meta = atifToolsBag(step.extra);
    const hasToolCalls = (step.tool_calls?.length ?? 0) > 0;
    const precededByTool = meta?.["preceded_by_tool"] === true;
    const timestamp = formatTurnTimestamp(step.timestamp, timeZone);

    if (text.length > 0) {
      if (prevWasVisibleAgent && !prevStepHadTool && !precededByTool && !hasToolCalls) {
        warnings.push({
          cardIndex,
          cardId: card.id,
          trajectoryId: card.trajectoryId,
          stepId: step.step_id,
          timestamp,
          kind: "consecutive_agent_steps",
          detail: "Adjacent visible agent step with no intervening tool call or user turn",
          snippet: text.slice(0, 140).replace(/\n/g, " "),
        });
      }
      prevWasVisibleAgent = true;
      prevStepHadTool = hasToolCalls;
    } else if (hasToolCalls) {
      prevStepHadTool = true;
    }

    const visualizations = meta?.["visualizations"];
    if (Array.isArray(visualizations)) {
      for (const item of visualizations) {
        if (typeof item !== "string" || item.length === 0) continue;
        warnings.push({
          cardIndex,
          cardId: card.id,
          trajectoryId: card.trajectoryId,
          stepId: step.step_id,
          timestamp,
          kind: "embedded_visualization",
          detail: `Embedded visualization ${JSON.stringify(item)}`,
          snippet: item,
          src: item,
        });
      }
    }
  }
}
