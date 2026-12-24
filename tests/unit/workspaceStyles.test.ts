import { describe, expect, test } from "bun:test";

const channelLuminance = (channel: number) => {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

const contrastRatio = (foreground: string, background: string) => {
  const luminance = (hex: string) => {
    const channels = hex
      .slice(1)
      .match(/.{2}/g)!
      .map((channel) => channelLuminance(Number.parseInt(channel, 16)));
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const foregroundLuminance = luminance(foreground);
  const backgroundLuminance = luminance(background);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
};

const readCssBlock = (scssContent: string, selector: string) => {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    scssContent.match(
      new RegExp(`(?:^|\\n)${escapedSelector}\\s*\\{([\\s\\S]*?)\\n\\}`),
    )?.[1] ?? ""
  );
};

const readHexToken = (block: string, token: string) => {
  const value = block.match(
    new RegExp(`--${token}:\\s*(#[0-9a-f]{6})`, "i"),
  )?.[1];
  expect(value).toBeTruthy();
  return value!;
};

const readWorkspaceStyles = async () => {
  const files = [
    "WorkspaceHome.scss",
    "_workspace-theme.scss",
    "_workspace-navigation.scss",
    "_workspace-boards.scss",
    "_workspace-dialogs.scss",
    "_workspace-responsive.scss",
    "_workspace-overrides.scss",
  ];
  const contents = await Promise.all(
    files.map((file) => Bun.file(`excalidraw-app/components/${file}`).text()),
  );
  return contents.join("\n");
};

describe("workspace styling guards", () => {
  test("Safari board layout avoids content-visibility to prevent scroll stutter and guards virtual grid", async () => {
    const scssContent = await readWorkspaceStyles();

    // 1. 确保 .board-card 绝不引入 content-visibility 或 contain-intrinsic-size
    expect(scssContent).toContain(".board-card {");
    const boardCardRule =
      scssContent.match(/(?:^|\n)\.board-card\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(boardCardRule).not.toMatch(/content-visibility/);
    expect(boardCardRule).not.toMatch(/contain-intrinsic-size/);

    // 2. 确保虚拟列表容器明确声明了 overflow-anchor: none 防止浏览器原生滚动锚定干扰
    expect(scssContent).toMatch(
      /\.board-grid-virtualized\s*\{[^}]*overflow-anchor:\s*none;/,
    );

    // 3. 确保 .workspace-home 容器启用 -webkit-overflow-scrolling: touch
    expect(scssContent).toMatch(
      /\.workspace-home\s*\{[^}]*-webkit-overflow-scrolling:\s*touch;/,
    );
  });

  test("keeps workspace navigation and empty thumbnails at WCAG AA contrast", async () => {
    const workspaceStyles = await readWorkspaceStyles();
    const themeTokens = await Bun.file("excalidraw-app/index.scss").text();
    const lightTokens = readCssBlock(themeTokens, ":root");
    const darkTokens = readCssBlock(themeTokens, "html.dark");

    const lightMuted = readHexToken(lightTokens, "text-secondary");
    const lightSidebar = readHexToken(lightTokens, "surface-sidebar");
    const lightPanel = readHexToken(lightTokens, "surface-panel");
    const darkMuted = readHexToken(darkTokens, "text-secondary");
    const darkSidebar = readHexToken(darkTokens, "surface-sidebar");

    expect(contrastRatio(lightMuted, lightSidebar)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightMuted, lightPanel)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkMuted, darkSidebar)).toBeGreaterThanOrEqual(4.5);

    const navigationRule = readCssBlock(
      workspaceStyles,
      ".workspace-nav button,\n.folder-row > button:first-child",
    );
    const thumbnailRule = readCssBlock(
      workspaceStyles,
      ".board-thumbnail-empty",
    );
    expect(navigationRule).toContain("color: var(--workspace-muted)");
    expect(thumbnailRule).toContain("color: var(--workspace-muted)");
    expect(workspaceStyles).toMatch(
      /html\.dark \.workspace-nav button:hover,\s*html\.dark \.folder-row:hover\s*\{[^}]*background:\s*var\(--workspace-surface-hover\)/,
    );
  });

  test("keeps navigation and search controls usable when text is enlarged", async () => {
    const workspaceStyles = await readWorkspaceStyles();
    const customSelectStyles = await Bun.file(
      "excalidraw-app/components/CustomSelect.scss",
    ).text();

    expect(workspaceStyles).toMatch(
      /\.workspace-search\s*\{[^}]*container-type:\s*inline-size;/,
    );
    expect(workspaceStyles).toMatch(
      /@container\s*\(max-width:\s*14rem\)\s*\{[^}]*\.workspace-search kbd\s*\{[^}]*display:\s*none;/s,
    );
    expect(workspaceStyles).toMatch(
      /\.workspace-nav\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;[^}]*overflow-x:\s*visible;/s,
    );
    expect(workspaceStyles).toMatch(
      /\.workspace-layout\s*\{[^}]*grid-template-columns:\s*clamp\(\s*300px,\s*calc\(16rem \+ 44px\),\s*440px\s*\)/s,
    );
    expect(workspaceStyles).toMatch(
      /grid-template-columns:\s*clamp\(\s*210px,\s*calc\(11rem \+ 34px\),\s*360px\s*\)/s,
    );
    expect(customSelectStyles).toMatch(
      /\.custom-select__label\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s,
    );
  });

  test("derives the mobile sidebar surface from the active theme", async () => {
    const workspaceStyles = await readWorkspaceStyles();

    expect(workspaceStyles).toMatch(
      /\.workspace-sidebar\s*\{[^}]*background:\s*color-mix\(\s*in srgb,\s*var\(--workspace-sidebar\) 97%,\s*transparent\s*\)/s,
    );
    expect(workspaceStyles).not.toContain("rgba(244, 242, 236, 0.97)");
  });

  test("keeps typography, radii and durations inside the DESIGN.md sets", async () => {
    const workspaceStyles = await readWorkspaceStyles();
    const authStyles = await Bun.file(
      "excalidraw-app/components/AuthDialog.scss",
    ).text();
    const customSelectStyles = await Bun.file(
      "excalidraw-app/components/CustomSelect.scss",
    ).text();
    const commandPaletteStyles = await Bun.file(
      "excalidraw-app/components/WorkspaceCommandPalette.scss",
    ).text();
    const indexStyles = await Bun.file("excalidraw-app/index.scss").text();
    const allStyles = [
      workspaceStyles,
      authStyles,
      customSelectStyles,
      commandPaletteStyles,
      indexStyles,
    ].join("\n");

    const allowedFontSizes = new Set([
      "2rem",
      "1.25rem",
      "1rem",
      "0.875rem",
      "0.75rem",
      "0.6875rem",
      "0",
      "inherit",
      "var(--font-size, inherit)",
    ]);
    const fontSizes = [...allStyles.matchAll(/font-size:\s*([^;]+);/g)].map(
      (match) => match[1].trim(),
    );
    for (const fontSize of fontSizes) {
      expect(allowedFontSizes.has(fontSize)).toBe(true);
    }

    const allowedRadii = new Set([
      "0",
      "4px",
      "6px",
      "10px",
      "12px",
      "16px",
      "50%",
      "9999px",
      "var(--border-radius-md)",
    ]);
    const radii = [...allStyles.matchAll(/border-radius:\s*([^;]+);/g)].flatMap(
      (match) => match[1].trim().split(/\s+/),
    );
    for (const radius of radii) {
      expect(allowedRadii.has(radius)).toBe(true);
    }

    const componentStyles = [
      workspaceStyles,
      authStyles,
      customSelectStyles,
      commandPaletteStyles,
    ].join("\n");
    const rawDurations = componentStyles
      .split("\n")
      .filter((line) => /\d+ms/.test(line) && !line.includes("--duration-"));
    expect(rawDurations).toEqual([]);
    const shadowDeclarations = [
      ...componentStyles.matchAll(/box-shadow:\s*([^;]+);/g),
    ].map((match) => match[1].trim());
    for (const declaration of shadowDeclarations) {
      expect(
        declaration.startsWith("var(--shadow-") ||
          declaration === "none" ||
          declaration === "0 0 0 1px var(--workspace-border)" ||
          declaration === "0 0 0 2px var(--swatch-color)",
      ).toBe(true);
    }
    expect(componentStyles).not.toContain("transition: all");
    const directHexDeclarations = [
      ...componentStyles.matchAll(/([-\w]+)\s*:\s*([^;{}]+);/g),
    ]
      .filter((match) => !match[1].startsWith("--"))
      .map((match) => match[2])
      .filter(
        (value) => /#[0-9a-f]{3,8}\b/i.test(value) && !value.includes("var("),
      );
    expect(directHexDeclarations).toEqual([]);
    for (const banned of [
      "#e03131",
      "#c92a2a",
      "#b24a4a",
      "#cf4b32",
      "#6965db",
    ]) {
      expect(componentStyles.toLowerCase()).not.toContain(banned);
    }
  });

  test("editor dark theme overrides win over upstream theme variables", async () => {
    const indexStyles = await Bun.file("excalidraw-app/index.scss").text();
    // The doubled class raises specificity above upstream
    // .excalidraw.theme--dark, whose chunk loads later than index.scss.
    expect(indexStyles).toContain("&.theme--dark.theme--dark {");
    const upstreamTheme = await Bun.file(
      "packages/excalidraw/css/theme.scss",
    ).text();
    expect(upstreamTheme).toContain("--color-slider-track:");
    expect(indexStyles).toContain("--color-slider-track: #d8e2da;");
    expect(indexStyles).toContain("--color-slider-track: #2d3b33;");
  });

  test("keeps accent and danger tokens at WCAG AA contrast", async () => {
    const themeTokens = await Bun.file("excalidraw-app/index.scss").text();
    const lightTokens = readCssBlock(themeTokens, ":root");
    const darkTokens = readCssBlock(themeTokens, "html.dark");

    const lightCanvas = readHexToken(lightTokens, "surface-canvas");
    const darkCanvas = readHexToken(darkTokens, "surface-canvas");
    expect(
      contrastRatio(readHexToken(lightTokens, "accent-warning"), lightCanvas),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(readHexToken(darkTokens, "accent-warning"), darkCanvas),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        readHexToken(lightTokens, "accent-danger"),
        readHexToken(lightTokens, "accent-danger-surface"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        readHexToken(lightTokens, "text-on-brand"),
        readHexToken(lightTokens, "accent-danger-solid"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        readHexToken(darkTokens, "text-on-brand"),
        readHexToken(darkTokens, "accent-danger-solid"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
  });
});
