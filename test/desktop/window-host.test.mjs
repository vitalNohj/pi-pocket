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
    assert.match(env.document.adoptedStyleSheets[0].text, /var\(--pocket-glass-bg\) 82%/);
    assert.match(env.document.adoptedStyleSheets[0].text, /var\(--pocket-glass-desk\) 47%/);
    env.window.__piPocketWindow.update({ side: "right", width: 140, height: 34, tint: 40 });
    assert.equal(env.document.adoptedStyleSheets.length, 1);
    assert.match(env.document.adoptedStyleSheets[0].text, /var\(--pocket-glass-panel\) 40%/);
    env.window.__piPocketWindow.update({ side: "none", width: 0, height: 0, tint: null });
    assert.equal(overlay.visible, false);
    assert.equal(env.document.adoptedStyleSheets.length, 0);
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
