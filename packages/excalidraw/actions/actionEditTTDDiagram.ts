import { CaptureUpdateAction } from "@excalidraw/element";

import { DEFAULT_CATEGORIES } from "../components/CommandPalette/constants";
import { getTTDEditTarget } from "../components/TTDDialog/ttdMetadata";

import { register } from "./register";

export const actionEditTTDDiagram = register({
  name: "editTTDDiagram",
  category: DEFAULT_CATEGORIES.elements,
  label: (elements, appState, app) => {
    const target = getTTDEditTarget(
      app.scene.getSelectedElements(appState),
      elements,
    );
    return target?.kind === "outline"
      ? "labels.editOutline"
      : "labels.editMermaid";
  },
  keywords: ["mermaid", "markdown", "outline", "edit"],
  trackEvent: {
    category: "element",
  },
  predicate: (elements, appState, _, app) => {
    return Boolean(
      getTTDEditTarget(app.scene.getSelectedElements(appState), elements),
    );
  },
  perform: (elements, appState, _, app) => {
    const target = getTTDEditTarget(
      app.scene.getSelectedElements(appState),
      elements,
    );
    if (!target) {
      return false;
    }

    app.setOpenDialog({
      name: "ttd",
      tab: target.kind,
      editing: target,
    });

    return {
      captureUpdate: CaptureUpdateAction.NEVER,
    };
  },
});
