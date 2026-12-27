// The native macOS app's page in WebKit, with the window buttons the Mac host reports: on the left, 78 by 28 px. Tiled,
// the window under the traffic lights is cut around them in a step and the rest of its top stays where it is; the
// Windows notch is not used. Run with Playwright's WebKit:
//   npm install --no-save playwright && npx playwright install webkit
//   node test/desktop/window-step-webkit.mjs <screenshot folder>
// WEBKIT_EXECUTABLE runs another WebKit build. The Mac's WebKit has no `corner-shape`; Playwright's can have it, so
// the page is told it has none, as on the Mac.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const out = resolve(process.argv[2] ?? "window-step-webkit");
const port = 18000 + (process.pid % 1000);
const origin = `http://127.0.0.2:${port}`;
// What WindowChrome.swift's geometry() sends on a Mac: the traffic lights' width and height, on the left.
const MAC = { side: "left", width: 78, height: 28, tint: null, nativeDragContext: true };
// The light and dark halves of the app's own colors (web/themes.js).
const THEMES = { dark: "pocket-neutral", light: "pocket-neutral-light" };

const host = (await readFile(join(repo, "packaging/desktop/window/host.js"), "utf8"))
    .trim()
    .replace(/;$/, "");

await mkdir(out, { recursive: true });

const server = spawn(process.execPath, ["test/serve.ts", String(port), "127.0.0.2"], {
    cwd: repo,
    stdio: ["ignore", "pipe", "inherit"],
});

const owner = await new Promise((done, fail) => {
    let text = "";

    server.once("exit", (code) => fail(new Error(`test/serve.ts exited with ${code}`)));
    server.stdout.on("data", (chunk) => {
        text += chunk;
        const found = /owner: (\S+)/.exec(text);

        if (found) {
            done(found[1]);
        }
    });
});

const browser = await webkit.launch(
    process.env.WEBKIT_EXECUTABLE ? { executablePath: process.env.WEBKIT_EXECUTABLE } : {},
);

try {
    for (const [mode, theme] of Object.entries(THEMES)) {
        const context = await browser.newContext({ viewport: { width: 1216, height: 860 } });

        await context.addInitScript(`{
            const supports = CSS.supports.bind(CSS);
            CSS.supports = (...args) => !String(args[0]).includes("corner-shape") && supports(...args);
            localStorage.setItem("pocket.appearance", ${JSON.stringify(JSON.stringify({ theme }))});
        }
        ${host}(${JSON.stringify(origin)}, "key", ${JSON.stringify(MAC)}, () => {}, null);`);

        const page = await context.newPage();

        await page.goto(owner);
        await page.goto(`${origin}/`);
        // The step can be set before WebKit draws the first frame of the sidebar's entrance.
        await page.waitForFunction(
            () => {
                const sidebar = document.querySelector(".layout > .sidebar[data-controls-step]");

                return (
                    sidebar !== null &&
                    sidebar
                        .getAnimations()
                        .every(
                            (each) =>
                                each.animationName !== "popin" || each.playState === "finished",
                        )
                );
            },
            undefined,
            { timeout: 20_000 },
        );

        const shown = await page.evaluate(() => {
            const root = document.documentElement;
            const sidebar = document.querySelector(".layout > .sidebar");
            const rail = sidebar.querySelector(".places-rail");
            const style = getComputedStyle(sidebar);

            return {
                side: root.dataset.windowControls,
                tiling: root.dataset.tiling,
                mode: root.dataset.mode,
                notched: document.querySelectorAll("[data-controls-notch]").length,
                sidebarLeft: sidebar.getBoundingClientRect().left,
                sidebarTop: sidebar.getBoundingClientRect().top,
                sidebarMargin: style.marginTop,
                sidebarMarked: sidebar.hasAttribute("data-under-controls"),
                clip: style.clipPath,
                notch: [style.getPropertyValue("--notch-w"), style.getPropertyValue("--notch-h")],
                rail: rail.getAttribute("data-under-controls"),
                brandTop: rail.querySelector(".rail-brand").getBoundingClientRect().top,
                // What a click there reaches: the desk under the traffic lights, the sidebar beside them and below.
                hits: [
                    [40, 20],
                    [200, 20],
                    [40, 60],
                ].map(([x, y]) => sidebar.contains(document.elementFromPoint(x, y))),
            };
        });
        const file = join(out, `mac-step-${mode}.png`);

        await page.screenshot({ path: file });
        await context.close();

        assert.equal(shown.side, "left");
        assert.equal(shown.tiling, "on");
        assert.equal(shown.mode, mode);
        // Not the Windows notch, and the window is not moved down whole.
        assert.equal(shown.notched, 0);
        assert.equal(shown.sidebarMarked, false);
        assert.equal(shown.sidebarMargin, "0px");
        assert.ok(shown.sidebarTop < MAC.height, `the sidebar starts at ${shown.sidebarTop}px`);
        assert.ok(shown.clip.startsWith("polygon("), shown.clip);
        // As wide and deep as the buttons reach into the window, and Electron's 6 px gap more.
        assert.deepEqual(shown.notch, [
            `${Math.round(MAC.width - shown.sidebarLeft + 6)}px`,
            `${Math.round(MAC.height - shown.sidebarTop + 6)}px`,
        ]);
        // What the sidebar holds in that corner starts below the step.
        assert.equal(shown.rail, "push");
        assert.ok(shown.brandTop > MAC.height + 6, `the rail's mark is at ${shown.brandTop}px`);
        // Cut away under the traffic lights; beside them, the sidebar runs up to its top.
        assert.deepEqual(shown.hits, [false, true, true]);
        console.log(`ok ${mode}: ${file}`);
    }
} finally {
    await browser.close();
    server.kill("SIGTERM");
}
