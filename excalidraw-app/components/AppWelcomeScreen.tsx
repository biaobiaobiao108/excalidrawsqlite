import { FONT_FAMILY } from "@excalidraw/common";
import {
  Fonts,
  WelcomeScreen,
  useExcalidrawAPI,
} from "@excalidraw/excalidraw/index";
import { ImageIcon } from "@excalidraw/excalidraw/components/icons";
import { useI18n } from "@excalidraw/excalidraw/i18n";
import { newTextElement } from "@excalidraw/element";
import React, { useEffect } from "react";

const BrandLogo = () => (
  <span className="app-welcome-logo">
    <img src="/brand-icon.jpg" alt="" width={512} height={512} />
    <span>狐涂画板</span>
  </span>
);

export const AppWelcomeScreen: React.FC = React.memo(() => {
  const { t } = useI18n();
  const excalidrawAPI = useExcalidrawAPI();
  const lines = [
    t("welcomeScreen.app.cloud_heading"),
    t("welcomeScreen.app.cloud_heading_line2"),
  ].filter(Boolean);
  const headingText = lines.join(String.fromCharCode(10));

  useEffect(() => {
    const fontProbe = newTextElement({
      text: headingText,
      x: 0,
      y: 0,
      fontFamily: FONT_FAMILY.Excalifont,
    });

    void Fonts.loadElementsFonts([fontProbe]);
  }, [headingText]);

  const headingContent = (
    <>
      {lines.map((line, idx) => (
        <React.Fragment key={idx}>
          {line}
          {idx < lines.length - 1 && <br />}
        </React.Fragment>
      ))}
    </>
  );

  return (
    <WelcomeScreen>
      <WelcomeScreen.Center>
        <WelcomeScreen.Center.Logo>
          <BrandLogo />
        </WelcomeScreen.Center.Logo>
        <WelcomeScreen.Center.Heading>
          {headingContent}
        </WelcomeScreen.Center.Heading>
        <WelcomeScreen.Center.Menu>
          <WelcomeScreen.Center.MenuItem
            icon={ImageIcon}
            onSelect={() => excalidrawAPI?.setActiveTool({ type: "image" })}
          >
            {t("toolBar.image")}
          </WelcomeScreen.Center.MenuItem>
          <WelcomeScreen.Center.MenuItemHelp />
        </WelcomeScreen.Center.Menu>
        <p className="app-welcome-drop-hint">
          {t("welcomeScreen.app.dropHint")}
        </p>
      </WelcomeScreen.Center>
    </WelcomeScreen>
  );
});
