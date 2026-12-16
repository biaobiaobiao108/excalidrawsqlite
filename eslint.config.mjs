import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      ".wrangler/**",
      "out/**",
      "excalidraw-app/build/**",
      "server-build/**",
      "data/**",
      "coverage/**",
      "docs/**",
      "dev-docs/**",
      "examples/**",
      "packages/excalidraw/subset/**/*-bindings.ts",
      "packages/excalidraw/subset/**/*-wasm.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
  },
  {
    files: [
      "server/**/*.ts",
      "scripts/**/*.ts",
      "tests/**/*.{ts,tsx}",
      "eslint.config.mjs",
    ],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.bunBuiltin,
      },
    },
    rules: {
      "no-console": "off",
    },
  },
  {
    files: ["excalidraw-app/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}"],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-ignore": "allow-with-description",
          minimumDescriptionLength: 10,
        },
      ],
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-namespace": [
        "error",
        {
          allowDeclarations: true,
        },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          args: "none",
          caughtErrors: "none",
          varsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/no-unused-expressions": [
        "error",
        {
          allowShortCircuit: true,
          allowTernary: true,
        },
      ],
      "no-control-regex": "off",
      "no-empty": [
        "error",
        {
          allowEmptyCatch: true,
        },
      ],
      "no-loss-of-precision": "off",
      "preserve-caught-error": "off",
      "prefer-rest-params": "off",
    },
  },
  {
    files: ["packages/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["excalidraw-app/*", "**/excalidraw-app/*"],
              message: "Excalidraw 核心包不能反向依赖应用层。",
            },
            {
              group: ["server/*", "**/server/*"],
              message: "Excalidraw 核心包不能依赖服务端实现。",
            },
          ],
        },
      ],
      "@typescript-eslint/no-empty-object-type": "off",
      "@typescript-eslint/no-namespace": "off",
      "@typescript-eslint/no-this-alias": "off",
      "no-async-promise-executor": "off",
      "no-case-declarations": "off",
      "no-useless-assignment": "off",
    },
  },
  {
    files: ["**/*.{jsx,tsx}"],
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      "react-hooks/exhaustive-deps": "warn",
      "react-hooks/rules-of-hooks": "error",
    },
  },
);
