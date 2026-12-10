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

// A small DOM for the caption buttons: elements that hold children, attributes and listeners, and open as popovers.
function captionDom() {
    const make = (tag) => {
        const node = {
            tag,
            children: [],
            parentNode: null,
            attributes: new Map(),
            dataset: {},
            handlers: new Map(),
            open: false,
            shadow: null,
            style: new Map(),
            append(...items) {
                for (const item of items) {
                    item.parentNode?.children.splice(item.parentNode.children.indexOf(item), 1);
                    item.parentNode = node;
                    node.children.push(item);
                }
            },
            remove() {
                node.parentNode?.children.splice(node.parentNode.children.indexOf(node), 1);
                node.parentNode = null;
                node.open = false;
            },
            setAttribute(name, value) {
                node.attributes.set(name, String(value));
            },
            toggleAttribute(name, on) {
                if (on) {
                    node.attributes.set(name, "");
                } else {
                    node.attributes.delete(name);
                }
            },
            addEventListener(kind, handler) {
                node.handlers.set(kind, handler);
            },
            matches: (selector) => selector === ":popover-open" && node.open,
            showPopover() {
                assert.ok(node.parentNode, "a popover must be in the document to open");
                node.open = true;
            },
            attachShadow() {
                node.shadow = make("#shadow");

                return node.shadow;
            },
        };

        node.style.setProperty = (name, value) => node.style.set(name, value);

        return node;
    };

    return make;
}

test("the page draws the Windows caption buttons, over a modal too, and asks the host on a real click", () => {
    const make = captionDom();
    const html = make("html");
    const modals = [];
    const observers = [];
    const env = documentStart({
        globals: {
            MutationObserver: class {
                constructor(callback) {
                    this.callback = callback;
                }

                observe(_target, options) {
                    observers.push({ callback: this.callback, options });
                }
            },
        },
    });

    Object.assign(env.document, {
        documentElement: html,
        createElement: make,
        createElementNS: (_space, tag) => make(tag),
        querySelectorAll: (selector) => (selector === "dialog:modal" ? modals : []),
    });

    const caption = () =>
        [html, ...modals]
            .flatMap((parent) => parent.children)
            .find((n) => n.tag === "pi-pocket-caption");
    const button = (index) => caption().shadow.children[index];
    const geometry = {
        side: "right",
        width: 138,
        height: 32,
        tint: null,
        buttons: true,
        maximized: false,
        active: true,
    };

    env.window.__piPocketWindow.update(geometry);
    assert.equal(caption(), undefined, "no buttons before the page is ready");
    env.window.__piPocketWindow.ready(() => false);

    assert.equal(caption().parentNode, html);
    assert.equal(caption().open, true);
    assert.equal(caption().style.get("--pi-pocket-caption-width"), "138px");
    assert.equal(caption().style.get("--pi-pocket-caption-height"), "32px");
    assert.deepEqual(
        [0, 1, 2].map((index) => button(index).attributes.get("aria-label")),
        ["Minimize", "Maximize", "Close"],
    );

    // Only a real click asks the host; the host checks the pointer itself.
    button(0).handlers.get("click")({ isTrusted: false });
    button(0).handlers.get("click")({ isTrusted: true });

    // A modal makes the rest of the page inert: the buttons move into it, and back when it closes.
    const dialog = make("dialog");

    modals.push(dialog);
    env.window.__piPocketWindow.update({ ...geometry, maximized: true, active: false });
    assert.equal(caption().parentNode, dialog);
    assert.equal(caption().open, true);
    assert.equal(button(1).attributes.get("aria-label"), "Restore");
    assert.equal(caption().attributes.get("data-inactive"), "");
    button(1).handlers.get("click")({ isTrusted: true });
    button(2).handlers.get("click")({ isTrusted: true });
    modals.pop();
    env.window.__piPocketWindow.update(geometry);
    assert.equal(caption().parentNode, html);
    assert.equal(caption().attributes.has("data-inactive"), false);

    assert.deepEqual(
        env.messages.filter((m) => m.type === "caption").map((m) => m.action),
        ["minimize", "restore", "close"],
    );

    // A page that removes its open modal sends no close event: the change to the page's children moves the
    // buttons back out of it.
    modals.push(dialog);
    env.window.__piPocketWindow.update({ ...geometry, active: false });
    assert.equal(caption().parentNode, dialog);
    modals.pop();
    const watch = observers.find(({ options }) => options.attributeFilter?.includes("open"));

    assert.equal(watch?.options.childList, true, "the caption watches modals leave the page");
    watch.callback([]);
    assert.equal(caption().parentNode, html);

    // The system draws them (captionButtons "system"), or no Pi Pocket page reaches the top: the page draws none.
    env.window.__piPocketWindow.update({ ...geometry, buttons: false });
    assert.equal(caption(), undefined);
});
