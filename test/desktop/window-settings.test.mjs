import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { initialState } from "../../packaging/desktop/protocol/state.mjs";

const source = readFileSync(
    new URL("../../packaging/desktop/settings/settings.js", import.meta.url),
    "utf8",
);

async function mountSettings(platform, currentSection) {
    const elements = [];

    const makeElement = (tag) => {
        const element = {
            tag,
            tagName: tag?.toUpperCase(),
            children: [],
            get childNodes() {
                return this.children;
            },
            dataset: {},
            add() {},
            listeners: new Map(),
            addEventListener(type, listener) {
                this.listeners.set(type, listener);
            },
            focus() {},
            append(...items) {
                for (const item of items.filter((each) => each?.children)) {
                    item.parentNode = this;
                }

                this.children.push(...items.filter((item) => item?.children));
            },
            // A popover: open once it is shown, closed once it leaves the page.
            matches(selector) {
                return selector === ":popover-open" && this.popoverOpen === true;
            },
            showPopover() {
                this.popoverOpen = true;
            },
            remove() {
                this.parentNode?.children.splice(this.parentNode.children.indexOf(this), 1);
                this.parentNode = null;
                this.popoverOpen = false;
            },
            replaceChildren(...items) {
                this.children.length = 0;
                this.append(...items);
            },
            attributes: new Map(),
            // The custom properties set on an element: get() reads one back.
            style: Object.assign(new Map(), {
                setProperty(name, value) {
                    this.set(name, value);
                },
                removeProperty(name) {
                    this.delete(name);
                },
            }),
            setAttribute() {},
            getAttribute() {},
            removeAttribute() {},
            toggleAttribute(name, on) {
                this.attributes.set(name, on);
            },
            classList: { toggle() {}, add() {}, remove() {} },
            querySelector(selector) {
                return this.children.find((child) => child.tag === selector);
            },
            querySelectorAll() {
                return this.children.flatMap((child) =>
                    child.name && (child.tag === "input" || child.tag === "select")
                        ? [child]
                        : child.querySelectorAll(),
                );
            },
        };

        elements.push(element);

        return element;
    };

    const section = makeElement();

    section.dataset.section = currentSection;
    const state = initialState(platform, "1.0.0", false);
    const fields = new Map();
    const patches = [];
    const sent = [];
    const listeners = new Map();
    let receive;
    const document = {
        activeElement: null,
        documentElement: makeElement(),
        body: makeElement(),
        createElement: makeElement,
        createElementNS: (_space, tag) => makeElement(tag),
        createTextNode: (text) => ({ nodeType: 3, textContent: text }),
        querySelectorAll: () => [section],
        querySelector(selector) {
            if (!fields.has(selector)) {
                fields.set(selector, makeElement());
            }

            return fields.get(selector);
        },
        addEventListener(type, listener) {
            listeners.set(type, listener);
        },
    };

    runInNewContext(source, {
        document,
        // settings.css's --desk, unless the page set its own.
        getComputedStyle: (element) => ({
            getPropertyValue: (name) =>
                element.style.get(name) ??
                (name === "--desk"
                    ? element.dataset.theme === "dark"
                        ? "#0e0e14"
                        : "#e1e2e7"
                    : ""),
        }),
        Option: class {},
        matchMedia: () => ({ matches: false, addEventListener() {} }),
        Element: Object,
        getSelection: () => ({ isCollapsed: true }),
        setTimeout,
        clearTimeout,
        window: {
            chrome: {
                webview: {
                    addEventListener(_type, callback) {
                        receive = (data) => callback({ data: { v: 1, ...data } });
                    },
                    postMessage(packet) {
                        if (!packet.command) {
                            // Copy out of the page's realm for deepEqual.
                            sent.push(JSON.parse(JSON.stringify(packet)));

                            return;
                        }

                        if (packet.command === "getState") {
                            receive({ type: "section", section: currentSection });
                        } else {
                            patches.push(packet);
                        }

                        receive({ type: "result", id: packet.id, ok: true, value: state });
                    },
                },
            },
        },
    });
    await Promise.resolve();

    return { document, elements, listeners, patches, receive, sent, state };
}

async function recorder(platform) {
    const { elements, patches } = await mountSettings(platform, "window");
    const button = elements.find((element) => /^Change shortcut/.test(element.textContent));

    assert.ok(button, "Desktop Settings rendered the shortcut recorder");

    return {
        start: () => button.onclick(),
        press(key) {
            const before = patches.length;

            button.onkeydown({ ctrlKey: true, preventDefault() {}, stopPropagation() {}, ...key });

            return patches[before]?.value.window.shortcut;
        },
    };
}

// The selectors of the rule that draws Desktop Settings' text fields.
function textFieldSelectors() {
    const css = readFileSync(
        new URL("../../packaging/desktop/settings/settings.css", import.meta.url),
        "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = css.match(/(?:^|})\s*([^{}]*input\[type="text"\][^{}]*)\{/);

    assert.ok(rule, "settings.css has a rule for text fields");

    return rule[1].split(",").map((selector) => selector.trim());
}

test("the Host and Path fields of Another server are drawn as text fields", async () => {
    const { elements } = await mountSettings("windows", "home");
    const remote = elements.filter((element) => element.className === "choice-card")[1];

    remote.onclick();
    const host = elements.find((element) => element.placeholder === "127.0.0.1");
    const path = elements.find((element) => element.placeholder === "/");
    const selectors = textFieldSelectors();

    assert.equal(host?.type, "text");
    assert.equal(path?.type, "text");
    assert.ok(selectors.includes('input[type="text"]'));
    // An input created later with no type still gets the field's look.
    assert.ok(selectors.includes("input:not([type])"));
});

test("Desktop Settings draws its controls with the server's control colors", async () => {
    const { document, receive, state } = await mountSettings("windows", "home");
    const root = document.documentElement;
    const base = {
        dark: true,
        background: "#101010",
        panel: "#202020",
        text: "#f0f0f0",
        accent: "#3366ff",
    };
    const controls = {
        body: "#d0d0d0",
        muted: "#909090",
        card: "#262626",
        card2: "#2c2c2c",
        raised: "#333333",
        accentFill: "#2255ee",
        accentInk: "#000000",
        focusRing: "#44aaff",
    };
    const show = (theme, revision) =>
        receive({
            type: "state",
            state: { ...state, revision, window: { ...state.window, theme } },
        });

    show({ ...base, ...controls }, 1);
    assert.equal(root.style.get("--bg"), "#202020");
    assert.equal(root.style.get("--card"), "#262626");
    assert.equal(root.style.get("--card-2"), "#2c2c2c");
    assert.equal(root.style.get("--raised"), "#333333");
    assert.equal(root.style.get("--body"), "#d0d0d0");
    assert.equal(root.style.get("--muted"), "#909090");
    assert.equal(root.style.get("--accent-fill"), "#2255ee");
    assert.equal(root.style.get("--accent-ink"), "#000000");
    assert.equal(root.style.get("--focus-ring"), "#44aaff");

    // A palette saved before the control colors: settings.css derives them again.
    show(base, 2);
    assert.equal(root.style.get("--card"), undefined);
    assert.equal(root.style.get("--focus-ring"), undefined);
    assert.equal(root.style.get("--accent-ink"), "#ffffff");

    show(null, 3);
    assert.equal(root.style.get("--bg"), undefined);
    assert.equal(root.style.get("--accent-ink"), undefined);
});

test("Desktop Settings copies the web app's field, button and switch rules", () => {
    const css = readFileSync(
        new URL("../../packaging/desktop/settings/settings.css", import.meta.url),
        "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");

    const rule = (selector) => {
        const escaped = selector.replace(/[[\]()."]/g, "\\$&");
        const found = new RegExp(`(?:^|[},])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);

        assert.ok(found, `settings.css has a rule for ${selector}`);

        return found[1];
    };

    // web/style.css: input, textarea, select; .field input.
    assert.match(rule("textarea"), /background: var\(--card\);/);
    assert.match(rule("textarea"), /border: 1px solid var\(--hair-2\);/);
    assert.match(rule("textarea"), /border-radius: calc\(var\(--r-control\) \+ 1px\);/);
    assert.match(rule("textarea"), /font: 14\.5px\/1\.55 var\(--sans\);/);
    assert.match(rule("textarea:focus"), /border-color: var\(--accent-line\);/);
    assert.match(rule(":focus-visible"), /outline: 2px solid var\(--focus-ring\);/);
    // A field's own ring: the field rule's outline: none is more specific than :focus-visible alone.
    assert.match(rule("select:focus-visible"), /outline: 2px solid var\(--focus-ring\);/);
    // web/style.css: .button, .button.primary, .button.ghost, .button.danger.
    assert.match(rule("button"), /border-radius: var\(--r-control\);/);
    assert.match(rule("button"), /font: 500 13\.5px\/1\.55 var\(--sans\);/);
    assert.match(rule("button.primary"), /background: var\(--accent-fill\);/);
    assert.match(rule("button.secondary"), /background: var\(--card-2\);/);
    assert.match(rule("button.ghost"), /border-color: var\(--hair-2\);/);
    assert.match(rule("button.danger"), /background: var\(--err-soft\);/);
    // web/style.css: .switch.
    assert.match(rule('input[type="checkbox"]'), /width: 38px;\s*height: 22px;/);
    assert.match(rule('input[type="checkbox"]'), /background: var\(--hair-2\);/);
    assert.match(rule('input[type="checkbox"]:checked'), /background: var\(--accent-fill\);/);
    assert.doesNotMatch(css, /@import|url\(\s*["']?(https?:|\/\/)/);
});

test("Windows records the logical letter on an AZERTY keyboard", async () => {
    const shortcut = await recorder("windows");

    shortcut.start();
    assert.equal(shortcut.press({ key: "a", code: "KeyQ", keyCode: 0x41 }), "Ctrl+A");
});

test("Windows uses the number row's virtual keys even when Shift produces punctuation", async () => {
    const shortcut = await recorder("windows");

    shortcut.start();
    assert.equal(shortcut.press({ key: "1", code: "Numpad1", keyCode: 0x61 }), undefined);
    assert.equal(
        shortcut.press({ key: "!", code: "Digit7", keyCode: 0x31, shiftKey: true }),
        "Ctrl+Shift+1",
    );
});

test("macOS still records the physical position used by its native hotkey", async () => {
    const shortcut = await recorder("macos");

    shortcut.start();
    assert.equal(shortcut.press({ key: "a", code: "KeyQ", keyCode: 0x41 }), "Ctrl+Q");
});

test("a native effect update does not replace opacity while the user edits it", async () => {
    const { document, elements, patches, receive, state } = await mountSettings(
        "macos",
        "appearance",
    );
    const opacity = elements.find((element) => element.name === "opacity");
    const next = { ...state, revision: 1, window: { ...state.window, effect: "available" } };

    assert.equal(opacity.value, 82);
    document.activeElement = opacity;
    opacity.value = "2";
    receive({ type: "state", state: next });
    assert.equal(opacity.value, "2");

    opacity.value = "28";
    opacity.valueAsNumber = 28;
    document.activeElement = null;
    await opacity.onchange();
    assert.equal(patches.at(-1).value.appearance.opacity, 28);
});

test("a window theme update keeps the Updates picker control available", async () => {
    const { document, elements, patches, receive, state } = await mountSettings("macos", "updates");
    const button = elements.find((element) => element.textContent === "Select installer…");
    const updates = { ...state.updates, status: "downloading" };
    const theme = { dark: true };

    assert.ok(button.hidden);
    receive({
        type: "state",
        state: { ...state, revision: 1, updates, window: { ...state.window, theme } },
    });
    assert.equal(document.documentElement.dataset.theme, "dark");
    assert.ok(!button.hidden && !button.disabled);
    await button.onclick();
    assert.equal(patches.at(-1).value.id, "updates.selectInstaller");
});

test("the native window packet makes Desktop Settings see-through and leaves room for the buttons", async () => {
    const { document, receive } = await mountSettings("windows", "appearance");
    const root = document.documentElement;

    receive({
        type: "window",
        window: { side: "right", width: 138, height: 32, glass: true, tint: 40 },
    });
    assert.equal(root.dataset.windowOverlay, "right");
    assert.equal(root.style.get("--controls-width"), "138px");
    assert.equal(root.attributes.get("data-window-glass"), true);
    assert.equal(root.style.get("--controls-height"), "32px");
    // The main window's rule: the ground at 40 - 15 = 25%, the sidebar and page at 20% over it, 40% in all.
    assert.equal(root.style.get("--glass"), "25%");
    assert.equal(root.style.get("--glass-tile"), "20%");

    receive({
        type: "window",
        window: { side: "none", width: 0, height: 0, glass: false, tint: 82 },
    });
    assert.equal(root.dataset.windowOverlay, undefined);
    assert.equal(root.attributes.get("data-window-glass"), false);
    assert.equal(root.style.get("--controls-height"), "0px");
    assert.equal(root.style.get("--glass"), "67%");
    assert.equal(root.style.get("--glass-tile"), "45%");
});

test("Desktop Settings draws the Windows caption buttons when the window asks, and a real click asks the window", async () => {
    const { document, receive, sent } = await mountSettings("windows", "appearance");
    const caption = () =>
        document.body.children.find((each) => each.className === "caption-buttons");
    const geometry = {
        side: "right",
        width: 138,
        height: 32,
        glass: false,
        tint: 82,
        buttons: true,
    };

    receive({ type: "window", window: { ...geometry, buttons: false } });
    assert.equal(caption(), undefined);

    receive({ type: "window", window: { ...geometry, maximized: false, active: true } });
    assert.equal(caption().popoverOpen, true);
    assert.deepEqual(
        caption().children.map((button) => [button.className, button.dataset.action]),
        [
            ["minimize", "minimize"],
            ["maximize", "maximize"],
            ["close", "close"],
        ],
    );

    receive({ type: "window", window: { ...geometry, maximized: true, active: false } });
    assert.equal(caption().children[1].dataset.action, "restore");
    assert.equal(caption().attributes.get("data-inactive"), true);

    for (const [index, isTrusted] of [
        [0, false],
        [0, true],
        [1, true],
        [2, true],
    ]) {
        caption().children[index].listeners.get("click")({ isTrusted });
    }

    assert.deepEqual(
        sent.filter((packet) => packet.type === "caption").map((packet) => packet.action),
        ["minimize", "restore", "close"],
    );

    receive({ type: "window", window: { ...geometry, buttons: false } });
    assert.equal(caption(), undefined);
});

test("Desktop Settings reports its theme to the window and moves it from an empty bar", async () => {
    const { listeners, receive, sent, state } = await mountSettings("windows", "appearance");
    const bar = {
        closest: (selector) => (selector.includes(".topbar") ? {} : null),
        matches: () => false,
    };
    const button = { closest: () => ({}), matches: () => false };
    const press = (target, clientY = 10) =>
        listeners.get("mousedown")({
            isTrusted: true,
            button: 0,
            target,
            clientX: 12,
            clientY,
            detail: 2,
        });

    // With its ground, so the band under Windows' own buttons matches the page (settings.css's --desk).
    assert.deepEqual(sent.at(-1), { v: 1, type: "chrome", dark: false, desk: "#e1e2e7" });
    receive({
        type: "state",
        state: { ...state, revision: 1, window: { ...state.window, theme: { dark: true } } },
    });
    assert.deepEqual(sent.at(-1), { v: 1, type: "chrome", dark: true, desk: "#0e0e14" });
    // A server palette of the same lightness still changes the ground.
    const palette = { background: "#14161C", panel: "#202020", text: "#f0f0f0", accent: "#3366ff" };

    receive({
        type: "state",
        state: {
            ...state,
            revision: 2,
            window: { ...state.window, theme: { dark: true, ...palette } },
        },
    });
    assert.deepEqual(sent.at(-1), { v: 1, type: "chrome", dark: true, desk: "#14161c" });

    // Without the overlay, the system title bar moves the window.
    press(bar);
    assert.equal(sent.at(-1).type, "chrome");
    receive({
        type: "window",
        window: { side: "right", width: 138, height: 32, glass: false, tint: 82 },
    });
    press(button);
    assert.equal(sent.at(-1).type, "chrome");
    press(bar);
    assert.deepEqual(sent.at(-1), { v: 1, type: "drag", x: 12, y: 10, clicks: 2 });
});

test("Appearance names why See-through is off, under the toggle", async () => {
    const { elements, receive, state } = await mountSettings("windows", "appearance");
    // The See-through row's description, the small text under its name.
    const toggleName = elements.findIndex(
        (element) => element.tag === "strong" && element.textContent === "See-through background",
    );
    const note = () => elements[toggleName + 1];
    const show = (effect, transparent, revision) =>
        receive({
            type: "state",
            state: {
                ...state,
                revision,
                preferences: {
                    ...state.preferences,
                    appearance: { ...state.preferences.appearance, transparent },
                },
                window: { ...state.window, effect },
            },
        });

    assert.equal(note().tag, "small");
    show("effects-off", false, 1);
    assert.match(note().textContent, /Transparency effects is off/);
    show("remote-desktop", true, 2);
    assert.match(note().textContent, /Remote Desktop/);
    show("high-contrast", true, 3);
    assert.match(note().textContent, /contrast theme/);
    show("basic-blur", true, 4);
    assert.match(note().textContent, /Windows 10 blur/);
    // A reason that matters only while See-through is on stays quiet while it is off.
    show("page", false, 5);
    assert.equal(note().textContent, "Show the desktop behind Pi Pocket, with blur.");
    show("available", true, 6);
    assert.equal(note().textContent, "Show the desktop behind Pi Pocket, with blur.");
});
