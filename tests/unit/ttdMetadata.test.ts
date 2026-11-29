import { describe, expect, it } from "bun:test";
import { newElement } from "@excalidraw/element";

import {
  attachTTDMetadata,
  getTTDEditTarget,
} from "../../packages/excalidraw/components/TTDDialog/ttdMetadata";

const createRect = (id: string, groupIds: string[] = []) => ({
  ...newElement({
    type: "rectangle",
    x: 0,
    y: 0,
    width: 100,
    height: 50,
    groupIds,
  }),
  id,
});

describe("ttdMetadata", () => {
  it("attaches ttd metadata and outer groupId while preserving inner groups", () => {
    const elements = [createRect("el-1", ["inner-1"]), createRect("el-2")];

    const tagged = attachTTDMetadata(
      elements,
      "mermaid",
      "flowchart TD\n A-->B",
    );

    expect(tagged).toHaveLength(2);
    const groupId = tagged[0].groupIds.at(-1);
    expect(groupId).toBeTruthy();
    expect(tagged[0].groupIds).toEqual(["inner-1", groupId!]);
    expect(tagged[1].groupIds).toEqual([groupId!]);
    expect(tagged[0].customData?.ttd).toMatchObject({
      version: 1,
      kind: "mermaid",
      source: "flowchart TD\n A-->B",
    });
    expect(tagged[0].customData?.ttd.instanceId).toBe(
      tagged[1].customData?.ttd.instanceId,
    );
  });

  it("resolves all elements of a diagram even when only a single element is selected", () => {
    const tagged = attachTTDMetadata(
      [createRect("a"), createRect("b")],
      "outline",
      "# Root\n- Child",
    );

    const target = getTTDEditTarget([tagged[0]], tagged);
    expect(target).not.toBeNull();
    expect(target?.kind).toBe("outline");
    expect(target?.source).toBe("# Root\n- Child");
    expect(target?.targetElementIds).toEqual(["a", "b"]);
  });

  it("distinguishes duplicated diagrams by outerGroupId", () => {
    const original = attachTTDMetadata(
      [createRect("orig-1"), createRect("orig-2")],
      "mermaid",
      "flowchart LR\n A-->B",
    );
    const cloned = original.map((el, index) => ({
      ...el,
      id: `clone-${index + 1}`,
      groupIds: ["cloned-group"],
    }));

    const allElements = [...original, ...cloned];
    const target = getTTDEditTarget([cloned[0]], allElements);

    expect(target?.targetElementIds).toEqual(["clone-1", "clone-2"]);
    expect(target?.outerGroupId).toBe("cloned-group");
  });

  it("returns null when mixed with non-TTD elements", () => {
    const tagged = attachTTDMetadata(
      [createRect("a")],
      "mermaid",
      "flowchart TD\n A-->B",
    );
    const plain = createRect("plain");

    const target = getTTDEditTarget([tagged[0], plain], [...tagged, plain]);
    expect(target).toBeNull();
  });

  it("preserves original diagram groupId when wrapped in an outer group", () => {
    const tagged = attachTTDMetadata(
      [createRect("a"), createRect("b")],
      "mermaid",
      "flowchart TD\n A-->B",
    );
    const ttdGroupId = tagged[0].customData?.ttd.groupId;
    const wrapped = tagged.map((el) => ({
      ...el,
      groupIds: [...el.groupIds, "outer-super-group"],
    }));

    const target = getTTDEditTarget([wrapped[0]], wrapped);
    expect(target?.outerGroupId).toBe(ttdGroupId);
    expect(target?.targetElementIds).toEqual(["a", "b"]);
  });
});
