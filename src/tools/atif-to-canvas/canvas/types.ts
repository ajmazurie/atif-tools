const CANVAS_COLOR = /^(?:#[0-9A-Fa-f]{6}|[1-6])$/;

export interface CanvasTextNode {
  id: string;
  type: "text";
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  color?: string;
}

export interface CanvasEdge {
  id: string;
  fromNode: string;
  fromSide: "top";
  toNode: string;
  toSide: "top";
  color?: string;
}

export interface CanvasFile {
  nodes: CanvasTextNode[];
  edges: CanvasEdge[];
}

export interface CanvasOptions {
  width: number;
  gap: number;
  depthStep: number;
  height: number;
  color?: string;
  userStyle: "callout" | "heading" | "blockquote";
  timeZone: string;
  includeTools: boolean;
  includeThinking: boolean;
  branches: boolean;
  deeplinks: boolean;
}

/** Host zone, or UTC when the host does not name one. */
function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
}

/** Defaults for a caller that does not pass an override. */
export const DEFAULT_CANVAS_OPTIONS: CanvasOptions = {
  width: 740,
  gap: 120,
  depthStep: 260,
  height: 480,
  color: "#cccccc",
  userStyle: "callout",
  timeZone: hostTimeZone(),
  includeTools: false,
  includeThinking: false,
  branches: true,
  deeplinks: true,
};

/**
 * Checks the text-node canvas `trajectoryToCanvas` writes.
 * Every node is a text node, and every edge runs from top to top.
 */
export function validateCanvas(value: unknown): string[] {
  const errors: string[] = [];
  if (!isObject(value)) return ["canvas: expected an object"];
  const nodes = value["nodes"] ?? [];
  const edges = value["edges"] ?? [];
  if (!Array.isArray(nodes)) errors.push("canvas.nodes: expected an array");
  if (!Array.isArray(edges)) errors.push("canvas.edges: expected an array");
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return errors;

  const nodeIds = new Set<string>();
  nodes.forEach((node, index) => {
    const path = `nodes[${index}]`;
    if (!isObject(node)) {
      errors.push(`${path}: expected an object`);
      return;
    }
    const id = node["id"];
    if (typeof id !== "string" || id.length === 0) errors.push(`${path}.id: expected a non-empty string`);
    else if (nodeIds.has(id)) errors.push(`${path}.id: duplicate ${JSON.stringify(id)}`);
    else nodeIds.add(id);
    if (node["type"] !== "text") errors.push(`${path}.type: expected "text"`);
    if (typeof node["text"] !== "string") errors.push(`${path}.text: expected a string`);
    for (const field of ["x", "y", "width", "height"] as const) {
      if (!Number.isInteger(node[field])) errors.push(`${path}.${field}: expected an integer`);
    }
    if (node["color"] !== undefined && (typeof node["color"] !== "string" || !CANVAS_COLOR.test(node["color"]))) {
      errors.push(`${path}.color: expected a 6-digit hex color or a preset from "1" to "6"`);
    }
  });

  const edgeIds = new Set<string>();
  edges.forEach((edge, index) => {
    const path = `edges[${index}]`;
    if (!isObject(edge)) {
      errors.push(`${path}: expected an object`);
      return;
    }
    const id = edge["id"];
    if (typeof id !== "string" || id.length === 0) errors.push(`${path}.id: expected a non-empty string`);
    else if (edgeIds.has(id)) errors.push(`${path}.id: duplicate ${JSON.stringify(id)}`);
    else edgeIds.add(id);
    for (const field of ["fromNode", "toNode"] as const) {
      const target = edge[field];
      if (typeof target !== "string" || !nodeIds.has(target)) {
        errors.push(`${path}.${field}: expected the id of a node in this canvas`);
      }
    }
    for (const field of ["fromSide", "toSide"] as const) {
      if (edge[field] !== "top") errors.push(`${path}.${field}: expected "top"`);
    }
    if (edge["color"] !== undefined && (typeof edge["color"] !== "string" || !CANVAS_COLOR.test(edge["color"]))) {
      errors.push(`${path}.color: expected a 6-digit hex color or a preset from "1" to "6"`);
    }
  });
  return errors;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
