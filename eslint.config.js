import stylistic from "@stylistic/eslint-plugin";
import prettier from "eslint-config-prettier/flat";
import tseslint from "typescript-eslint";

/**
 * What the browser gives the web app. By name, as a full list holds `name`, `event`, `open` and `close` too, which hide
 * a missing import. Use another one: add it here.
 */
const BROWSER = `
    AbortController AbortSignal Blob BroadcastChannel CSS CSSFontFaceRule CSSLayerBlockRule CustomEvent DOMMatrixReadOnly DOMParser Element
    Event EventSource File HTMLButtonElement HTMLElement HTMLIFrameElement HTMLTextAreaElement
    Highlight Image IntersectionObserver MessageChannel MutationObserver Node Notification
    ResizeObserver Response StaticRange TextDecoder TextEncoder URL URLSearchParams
    addEventListener atob caches cancelAnimationFrame cancelIdleCallback customElements clearInterval clearTimeout confirm console
    createImageBitmap crypto devicePixelRatio dispatchEvent document fetch getComputedStyle
    getSelection history indexedDB innerHeight innerWidth isSecureContext localStorage location
    matchMedia navigator performance prompt queueMicrotask removeEventListener requestAnimationFrame
    requestIdleCallback self sessionStorage setInterval setTimeout structuredClone
    visualViewport window
`;

// Layout: Prettier formats, and these rules give the code room to breathe. The web app's JavaScript also gets the
// checks TypeScript gives the rest: no name that nothing defines, and no import, variable, or parameter left unused
// (`tsconfig.json` `noUnusedLocals`).
export default [
    {
        ignores: [
            "**/node_modules/**",
            "**/.venv/**",
            "data/**",
            "docs-site/dist/**",
            "docs-site/.astro/**",
        ],
    },
    {
        files: ["**/*.ts"],
        languageOptions: {
            parser: tseslint.parser,
        },
    },
    prettier,
    {
        files: ["web/**/*.js"],
        languageOptions: {
            globals: Object.fromEntries(
                BROWSER.trim()
                    .split(/\s+/)
                    .map((name) => [name, "readonly"]),
            ),
        },
        rules: {
            "no-undef": "error",
        },
    },
    {
        files: ["**/*.{js,mjs,cjs,ts}"],
        plugins: {
            "@stylistic": stylistic,
        },
        rules: {
            curly: ["error", "all"],
            "@stylistic/padding-line-between-statements": [
                "error",
                { blankLine: "always", prev: "directive", next: "*" },
                { blankLine: "any", prev: "directive", next: "directive" },
                { blankLine: "always", prev: ["const", "let", "var"], next: "*" },
                {
                    blankLine: "any",
                    prev: ["const", "let", "var"],
                    next: ["const", "let", "var"],
                },
                {
                    blankLine: "always",
                    prev: "*",
                    next: ["block-like", "return", "throw"],
                },
                { blankLine: "always", prev: "block-like", next: "*" },
            ],
        },
    },
    {
        files: ["web/**/*.js"],
        rules: {
            // `_name` is one that must be there and is not read (a loop that only counts); a key left out of a rest
            // (`const { gone, ...kept }`) is there to be left out.
            "no-unused-vars": [
                "error",
                {
                    args: "after-used",
                    caughtErrors: "all",
                    ignoreRestSiblings: true,
                    varsIgnorePattern: "^_",
                    argsIgnorePattern: "^_",
                },
            ],
        },
    },
];
