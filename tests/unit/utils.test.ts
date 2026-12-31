import { describe, expect, it } from "bun:test";

import { newElement } from "../../packages/element/src/newElement";
import { pointFrom } from "../../packages/math/src/point";
import type { ExcalidrawEllipseElement } from "../../packages/element/src/types";
import type { Radians } from "../../packages/math/src/types";

import {
  getEllipseShape,
  pointInEllipse,
  pointOnEllipse,
} from "../../packages/utils/src/shape";

const ellipseElement = newElement({
  type: "ellipse",
  x: 10,
  y: 20,
  width: 40,
  height: 20,
  angle: 0 as Radians,
}) as unknown as ExcalidrawEllipseElement;

const ellipseData = () => {
  const shape = getEllipseShape(ellipseElement);
  if (shape.type !== "ellipse") {
    throw new Error("expected ellipse shape");
  }
  return shape.data;
};

describe("pure shape utilities", () => {
  it("converts an ellipse element into a geometric shape", () => {
    expect(getEllipseShape(ellipseElement)).toEqual({
      type: "ellipse",
      data: {
        center: pointFrom(30, 30),
        angle: 0 as Radians,
        halfWidth: 20,
        halfHeight: 10,
      },
    });
  });

  it.each([
    { point: [30, 30], inside: true },
    { point: [50, 30], inside: true },
    { point: [51, 30], inside: false },
    { point: [30, 41], inside: false },
  ])("checks ellipse containment for $point", ({ point, inside }) => {
    expect(pointInEllipse(pointFrom(point[0], point[1]), ellipseData())).toBe(
      inside,
    );
  });

  it("finds a point on the rotated ellipse boundary", () => {
    const shape = getEllipseShape({
      ...ellipseElement,
      angle: (Math.PI / 2) as Radians,
    });
    if (shape.type !== "ellipse") {
      throw new Error("expected ellipse shape");
    }
    expect(pointOnEllipse(pointFrom(30, 50), shape.data)).toBe(true);
    expect(pointOnEllipse(pointFrom(50, 30), shape.data)).toBe(false);
  });
});
