import { THEME } from "@excalidraw/excalidraw";
import { useEffect, useLayoutEffect, useState } from "react";

import type { Theme } from "@excalidraw/element/types";

import { STORAGE_KEYS } from "./app_constants";

const getDarkThemeMediaQuery = (): MediaQueryList | undefined =>
  window.matchMedia?.("(prefers-color-scheme: dark)");

const syncDocumentDarkClass = (theme: Theme) => {
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", theme === THEME.DARK);
  }
};

export const useHandleAppTheme = () => {
  const [appTheme, setAppTheme] = useState<Theme | "system">(() => {
    try {
      return (
        (localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_THEME) as
          Theme | "system" | null) || THEME.LIGHT
      );
    } catch {
      return THEME.LIGHT;
    }
  });
  const [editorTheme, setEditorTheme] = useState<Theme>(THEME.LIGHT);

  useEffect(() => {
    const mediaQuery = getDarkThemeMediaQuery();

    const handleChange = (e: MediaQueryListEvent) => {
      const nextTheme = e.matches ? THEME.DARK : THEME.LIGHT;
      setEditorTheme(nextTheme);
      syncDocumentDarkClass(nextTheme);
    };

    if (appTheme === "system") {
      mediaQuery?.addEventListener("change", handleChange);
    }

    return () => {
      mediaQuery?.removeEventListener("change", handleChange);
    };
  }, [appTheme]);

  useLayoutEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.LOCAL_STORAGE_THEME, appTheme);
    } catch {
      // Ignore storage access errors in restricted browser contexts.
    }

    const nextTheme =
      appTheme === "system"
        ? getDarkThemeMediaQuery()?.matches
          ? THEME.DARK
          : THEME.LIGHT
        : appTheme;
    setEditorTheme(nextTheme);
    syncDocumentDarkClass(nextTheme);
  }, [appTheme]);

  return { editorTheme, appTheme, setAppTheme };
};
