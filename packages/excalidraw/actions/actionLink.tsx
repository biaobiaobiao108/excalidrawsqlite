import {
  getNonDeletedElements,
  isEmbeddableElement,
} from "@excalidraw/element";

import { KEYS } from "@excalidraw/common";

import { CaptureUpdateAction } from "@excalidraw/element";

import { IconButton } from "../components/IconButton";
import { getContextMenuLabel } from "../components/hyperlink/Hyperlink";
import { LinkIcon } from "../components/icons";
import { t } from "../i18n";
import { getSelectedElements } from "../scene";
import { getShortcutKey } from "../shortcut";

import { register } from "./register";

export const actionLink = register({
  name: "hyperlink",
  label: (elements, appState) =>
    getContextMenuLabel(getNonDeletedElements(elements), appState),
  icon: LinkIcon,
  perform: (elements, appState) => {
    if (appState.showHyperlinkPopup === "editor") {
      return false;
    }

    return {
      elements,
      appState: {
        ...appState,
        showHyperlinkPopup: "editor",
        openMenu: null,
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    };
  },
  trackEvent: { category: "hyperlink", action: "click" },
  // Ctrl+K on every platform: Cmd+K (macOS) and Alt+K (other platforms) open
  // the command palette, so CtrlOrCmd+K would conflict there.
  keyTest: (event) =>
    event.ctrlKey && !event.metaKey && !event.altKey && event.key === KEYS.K,
  predicate: (elements, appState) => {
    const selectedElements = getSelectedElements(elements, appState);
    return selectedElements.length === 1;
  },
  PanelComponent: ({ elements, appState, updateData }) => {
    const selectedElements = getSelectedElements(elements, appState);

    return (
      <IconButton
        type="toggle"
        icon={LinkIcon}
        aria-label={t(
          getContextMenuLabel(getNonDeletedElements(elements), appState),
        )}
        title={`${
          isEmbeddableElement(elements[0])
            ? t("labels.link.labelEmbed")
            : t("labels.link.label")
        } - ${getShortcutKey("Ctrl+K")}`}
        onSelect={() => updateData(null)}
        checked={selectedElements.length === 1 && !!selectedElements[0].link}
      />
    );
  },
});
