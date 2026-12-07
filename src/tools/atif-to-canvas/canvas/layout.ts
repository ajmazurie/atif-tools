import {
  atifToolsBag,
  buildTrajectoryTree,
  messageText,
  nodeTitle,
  preorder,
  sessionNodeId,
  shortHash,
  type TrajectoryNode,
} from "../../../commons/trajectory/tree.js";

export type Card = TrajectoryNode;
export const buildCardTree = buildTrajectoryTree;
export const cardIdForSession = sessionNodeId;
export const cardTitle = nodeTitle;
export { atifToolsBag, messageText, preorder };

export function edgeId(parentId: string, childId: string): string {
  return shortHash(`edge|${parentId}|${childId}`);
}
