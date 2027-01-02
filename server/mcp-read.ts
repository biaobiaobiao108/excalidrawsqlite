import type { ExcalidrawElement } from "@excalidraw/element/types";

/** Semantic read view: preserve every active object, fold owned labels, omit paint/editor state. */
export const compactDrawingElements = (
  current: readonly ExcalidrawElement[],
) => {
  const byId = new Map<string, ExcalidrawElement>();
  for (const element of current) {
    if (!element.isDeleted) byId.set(element.id, element);
  }
  const labels = new Map<string, ExcalidrawElement & { type: "text" }>();
  const labelOwners = new Map<string, string>();
  for (const element of current) {
    if (element.isDeleted) continue;
    if (element.type !== "text" || !element.containerId) continue;
    const owner = byId.get(element.containerId);
    if (
      !owner?.boundElements?.some(
        (bound) => bound.type === "text" && bound.id === element.id,
      )
    )
      continue;
    // Malformed scenes with multiple labels still expose every extra text object.
    if (labels.has(owner.id)) continue;
    labels.set(owner.id, element);
    labelOwners.set(element.id, owner.id);
  }
  const elements: Record<string, unknown>[] = [];
  for (const element of current) {
    if (element.isDeleted || labelOwners.has(element.id)) continue;
    const label = labels.get(element.id);
    const fields = element as unknown as Record<string, unknown>;
    const projected: Record<string, unknown> = {
      id: element.id,
      type: element.type,
      x: element.x,
      y: element.y,
      width: element.width,
      height: element.height,
    };
    if (element.angle) {
      projected.rotation = Number(
        ((element.angle * 180) / Math.PI).toFixed(10),
      );
    }
    if (label) {
      projected.text = label.originalText;
      projected.labelId = label.id;
    } else if (element.type === "text") {
      projected.text = element.originalText;
      if (element.containerId) projected.containerId = element.containerId;
    }
    if ("points" in element) projected.points = element.points;
    if (element.type === "arrow") {
      if (element.startBinding) {
        projected.startBinding = { elementId: element.startBinding.elementId };
      }
      if (element.endBinding) {
        projected.endBinding = { elementId: element.endBinding.elementId };
      }
      projected.startArrowhead = element.startArrowhead;
      projected.endArrowhead = element.endArrowhead;
    }
    if (element.frameId) projected.frameId = element.frameId;
    if (typeof fields.name === "string") projected.name = fields.name;
    if (typeof fields.link === "string") projected.link = fields.link;
    elements.push(projected);
  }
  return { elements, labelOwners };
};
