import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const code = readFileSync(
    new URL("../../packaging/desktop/window/host.js", import.meta.url),
    "utf8",
);
const origin = "http://127.0.0.1:1234";

function documentStart({
    frame = false,
    effectiveOrigin = origin,
    legacy = false,
    downloadBase = "",
    controls = false,
    signIn = false,
    globals = {},
} = {}) {
    const attrs = new Map();
    const loaded = [];
    const style = new Map();
    const html = {
        toggleAttribute(name, on) {
            attrs.set(name, on);
        },
        hasAttribute: (name) => name === "data-window-controls" && controls,
        style: {
            setProperty(name, value) {
                style.set(name, value);
            },
            removeProperty(name) {
                style.delete(name);
            },
        },
    };
    const messages = [];
    const handlers = new Map();
    const window = { origin: effectiveOrigin };

    window.top = frame ? {} : window;
    const navigator = {};
    const scope = {
        window,
        navigator,
        location: { origin },
        document: {
            documentElement: html,
            adoptedStyleSheets: [],
            addEventListener: (kind, handler) => loaded.push([kind, handler]),
            querySelector: () => null,
            body: { classList: { contains: (name) => name === "plain-page" && signIn } },
        },
        CSSStyleSheet: class {
            replaceSync(text) {
                this.text = text;
            }
        },
        EventTarget,
        Event,
        Element: class {
            closest() {
                return this;
            }
            hasAttribute() {
                return true;
            }
        },
        DOMRect: class {
            constructor(x = 0, y = 0, width = 0, height = 0) {
                Object.assign(this, { x, y, width, height });
            }
        },
        MutationObserver: class {
            observe() {}
        },
        matchMedia: () => ({ addEventListener() {} }),
        requestAnimationFrame: () => 1,
        addEventListener: (kind, handler) => handlers.set(kind, handler),
        URL,
        innerWidth: 900,
        ...globals,
    };

    vm.runInNewContext(code, scope)(
        origin,
        "test-window",
        legacy ? null : { side: "left", width: 76, height: 32, tint: null },
        (message) => messages.push(message),
        downloadBase,
    );

    return { ...scope, attrs, style, messages, handlers, loaded };
}

test("the document-start overlay stays out of a frame or an opaque document", () => {
    assert.equal(documentStart({ frame: true }).navigator.windowControlsOverlay, undefined);
    assert.equal(documentStart({ effectiveOrigin: "null" }).window.__piPocketWindow, undefined);
});

test("layout reads native button bounds at startup and after geometry changes", () => {
    const env = documentStart();
    const overlay = env.navigator.windowControlsOverlay;
    const events = [];

    overlay.addEventListener("geometrychange", (event) => events.push(event));

    assert.equal(overlay.visible, true);
    assert.equal(overlay.getTitlebarAreaRect().x, 76);
    env.window.__piPocketWindow.update({ side: "right", width: 140, height: 34, tint: 82 });
    assert.equal(events.length, 1);
    assert.equal(events[0].titlebarAreaRect.width, 760);
    assert.equal(env.document.adoptedStyleSheets.length, 0);
    env.window.__piPocketWindow.ready(() => false);
    // The see-through grounds are the host's own sheet: an older server page turns see-through too.
    assert.equal(env.document.adoptedStyleSheets.length, 1);
    // The ground at 82 - 15 = 67%, and each tile at 45% over it: 1 - 0.33 * 0.55 = 82%, the slider's value.
    assert.match(env.document.adoptedStyleSheets[0].text, /var\(--pocket-glass-bg\) 45%/);
    assert.match(env.document.adoptedStyleSheets[0].text, /var\(--pocket-glass-desk\) 67%/);
    env.window.__piPocketWindow.update({ side: "right", width: 140, height: 34, tint: 40 });
    assert.equal(env.document.adoptedStyleSheets.length, 1);
    assert.match(env.document.adoptedStyleSheets[0].text, /var\(--pocket-glass-panel\) 20%/);
    env.window.__piPocketWindow.update({ side: "none", width: 0, height: 0, tint: null });
    assert.equal(overlay.visible, false);
    assert.equal(env.document.adoptedStyleSheets.length, 0);
});

test("a see-through window's tiles show at the slider's opacity over its clearer ground", () => {
    for (const tint of [0, 40, 60, 82, 100]) {
        const env = documentStart();

        env.window.__piPocketWindow.update({ side: "right", width: 140, height: 34, tint });
        env.window.__piPocketWindow.ready(() => false);

        const text = env.document.adoptedStyleSheets[0].text;
        const desk = Number(/html \{[^}]*var\(--pocket-glass-desk\) (\d+)%/.exec(text)[1]);
        const tiles = ["bg", "panel", "desk"].map((name) =>
            Number(
                new RegExp(`--${name}: [^;]*var\\(--pocket-glass-${name}\\) (\\d+)%`).exec(text)[1],
            ),
        );

        assert.equal(desk, Math.max(0, tint - 15));

        for (const tile of tiles) {
            const shown = 100 - ((100 - tile) * (100 - desk)) / 100;

            assert.ok(Math.abs(shown - tint) <= 0.5, `tint ${tint}: a tile shows at ${shown}%`);
        }
    }
});

test("the published palette carries the web app's control colors for Desktop Settings", () => {
    const tokens = {
        "--desk": "#0e0e14",
        "--panel": "#1a1b26",
        "--text": "#c0caf5",
        "--accent": "#7aa2f7",
        "--body": "#a9b1d6",
        "--muted": "#878ca9",
        "--card": "#1e1f2b",
        "--card-2": "#232431",
        "--raised": "#2b2d3c",
        "--accent-fill": "#7aa2f7",
        "--accent-ink": "#1a1b26",
        // A token that does not resolve to an opaque color is left out, not sent as a guess.
        "--focus-ring": "transparent",
    };
    const frames = [];
    let root;
    const env = documentStart({
        globals: {
            requestAnimationFrame: (callback) => frames.push(callback),
            // Resolves a #rrggbb token to its pixel, and anything else to a clear one, as a canvas does.
            getComputedStyle: (element) =>
                element === root
                    ? { colorScheme: "dark", getPropertyValue: (token) => tokens[token] ?? "" }
                    : { color: element.style.color },
        },
    });

    root = env.document.documentElement;

    root.append = () => {};

    env.document.createElement = (tag) =>
        tag === "canvas"
            ? {
                  getContext: () => ({
                      clearRect() {},
                      fillRect() {},
                      getImageData() {
                          const hex = /^#[0-9a-f]{6}$/.test(this.fillStyle) ? this.fillStyle : "";

                          return {
                              data: hex
                                  ? [1, 3, 5]
                                        .map((at) => parseInt(hex.slice(at, at + 2), 16))
                                        .concat(255)
                                  : [0, 0, 0, 0],
                          };
                      },
                  }),
              }
            : { style: {}, remove() {} };
    env.window.__piPocketWindow.ready(() => false);
    frames.shift()();

    const theme = env.messages.find((message) => message.type === "theme");

    assert.deepEqual(
        { ...theme, key: undefined, type: undefined },
        {
            key: undefined,
            type: undefined,
            dark: true,
            background: "#0e0e14",
            panel: "#1a1b26",
            text: "#c0caf5",
            accent: "#7aa2f7",
            body: "#a9b1d6",
            muted: "#878ca9",
            card: "#1e1f2b",
            card2: "#232431",
            raised: "#2b2d3c",
            accentFill: "#7aa2f7",
            accentInk: "#1a1b26",
        },
    );
});

test("a page that lays out under the buttons without calling ready() is adopted after it loads", () => {
    const older = documentStart({ controls: true });

    assert.equal(older.messages.length, 0);

    for (const [, handler] of older.loaded) {
        handler();
    }

    older.handlers.get("load")();
    assert.deepEqual(
        older.messages.map((message) => message.type),
        ["ready"],
    );

    const signIn = documentStart({ signIn: true });

    for (const [, handler] of signIn.loaded) {
        handler();
    }

    assert.deepEqual(
        signIn.messages.map((message) => message.type),
        ["ready"],
    );

    const plain = documentStart();

    for (const [, handler] of plain.loaded) {
        handler();
    }

    assert.equal(plain.messages.length, 0);
});

test("only a user activation on an exact server route supplies direct-download provenance", () => {
    const env = documentStart();

    env.window.__piPocketWindow.ready(() => false);
    const click = env.handlers.get("click");
    const target = new env.Element();
    const valid = `${origin}/api/c/17/download?path=Folder%2Fnotes.txt`;

    for (const href of [
        "/api/c/17/download/extra?path=test",
        "/api/c/17/download?path=",
        "/api/c/17/download?path=a&path=b",
        "/api/c/temp/download?path=file",
        "/api/c/17/download?path=file#view",
        "/api/c/17/download?path=file&other=1",
        "/api/c/%31%37/download?path=file",
        "https://example.test/api/c/17/download?path=file",
    ]) {
        target.href = new URL(href, origin).href;
        click({ target, isTrusted: true });
    }

    target.href = valid;
    click({ target, isTrusted: false });
    click({ target, isTrusted: true });
    assert.equal(env.messages[0].type, "ready");
    assert.deepEqual(
        env.messages.filter(({ url }) => url).map(({ url }) => url),
        [valid],
    );
});

test("the legacy listener does not need a bridge handshake and uses only the configured base path", () => {
    const env = documentStart({ legacy: true, downloadBase: "/pocket/team" });
    const click = env.handlers.get("click");
    const target = new env.Element();
    const valid = `${origin}/pocket/team/api/c/1/download?path=notes.txt`;

    assert.equal(env.window.__piPocketWindow, undefined);
    assert.equal(env.navigator.windowControlsOverlay, undefined);

    for (const href of [
        "/api/c/1/download?path=notes.txt",
        "/pocket/teamwork/api/c/1/download?path=notes.txt",
        valid,
    ]) {
        target.href = new URL(href, origin).href;
        click({ target, isTrusted: true });
    }

    assert.deepEqual(
        env.messages.filter(({ url }) => url).map(({ url }) => url),
        [valid],
    );
    assert.equal(documentStart({ downloadBase: null }).handlers.has("click"), false);
});
