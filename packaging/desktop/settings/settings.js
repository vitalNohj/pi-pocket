(() => {
    const webview = window.chrome?.webview;
    const send = webview
        ? (packet) => webview.postMessage(packet)
        : (packet) => window.webkit.messageHandlers.desktopSettings.postMessage(packet);
    const listeners = new Set();
    const pending = new Map();
    let id = 0;
    let state;
    let section = "home";
    let card = "local";
    let remoteDraft;
    let busy = false;
    let savedTimer;

    let refresh = () => {};

    let leaveSection = () => {};

    const $ = (selector) => document.querySelector(selector);
    const content = $("#content");
    const systemDark = matchMedia("(prefers-color-scheme: dark)");
    const forcedColors = matchMedia("(forced-colors: active)");
    const NO_PAGE = "Start Pi Pocket or connect to a server first.";

    function call(command, value) {
        return new Promise((resolve, reject) => {
            if (pending.size >= 24) {
                reject(new Error("Wait for the current action to finish."));

                return;
            }

            const next = (id = (id % 2147483647) + 1);
            const timer = setTimeout(() => {
                pending.delete(next);
                reject(new Error("Pi Pocket did not complete the action in time."));
            }, 405000);

            pending.set(next, { resolve, reject, timer });

            try {
                send({ v: 1, id: next, command, ...(value === undefined ? {} : { value }) });
            } catch {
                pending.delete(next);
                clearTimeout(timer);
                reject(new Error("The desktop controller is not available."));
            }
        });
    }

    const api = {
        getState: () => call("getState"),
        subscribe(listener) {
            listeners.add(listener);

            if (state) {
                listener(state);
            }

            return () => listeners.delete(listener);
        },
        patchPreferences: (patch) => call("patchPreferences", patch),
        action: (id, data) => call("action", { id, ...(data === undefined ? {} : { data }) }),
    };

    function receive(packet) {
        if (packet?.v !== 1) {
            return;
        }

        if (packet.type === "result") {
            const request = pending.get(packet.id);

            if (!request) {
                return;
            }

            pending.delete(packet.id);
            clearTimeout(request.timer);

            if (packet.ok) {
                request.resolve(packet.value);
            } else {
                request.reject(new Error(packet.error?.message || "The action did not finish."));
            }
        } else if (packet.type === "state") {
            applyState(packet.state);
        } else if (packet.type === "section") {
            showSection(packet.section);
        } else if (packet.type === "window") {
            applyWindow(packet.window);
        }
    }

    // The native window tells this page where its own buttons are and whether the window is see-through. The
    // page leaves room under the buttons, lets an empty spot of a bar move the window, and clears its grounds.
    let frame = { side: "none", width: 0, height: 0, glass: false, tint: 100 };

    function applyWindow(next) {
        if (!next || typeof next !== "object") {
            return;
        }

        frame = next;
        const root = document.documentElement;
        const overlay = next.side === "left" || next.side === "right";
        const tint = Number.isInteger(next.tint) ? Math.min(100, Math.max(0, next.tint)) : 100;

        // The buttons sit at the top left on macOS and at the top right on Windows.
        if (overlay) {
            root.dataset.windowOverlay = next.side;
        } else {
            delete root.dataset.windowOverlay;
        }

        root.toggleAttribute("data-window-glass", next.glass === true);
        root.style.setProperty("--controls-height", `${overlay ? Math.max(0, next.height) : 0}px`);
        root.style.setProperty("--controls-width", `${overlay ? Math.max(0, next.width) : 0}px`);
        // The main window's rule (host.js tintRules): the ground a little clearer than the slider, and the sidebar over
        // it as much as it takes to show at the slider's opacity exactly.
        const ground = Math.max(0, tint - 15);

        root.style.setProperty("--glass", `${ground}%`);
        root.style.setProperty(
            "--glass-tile",
            `${Math.round(100 - ((100 - tint) * 100) / (100 - ground))}%`,
        );
        placeCaption();
    }

    // Windows, preferences.window.captionButtons "page": the window has no buttons of its own, and this page draws
    // minimize, maximize (or restore) and close under --controls-width by --controls-height, as the main window's
    // page does (window/host.js, the same glyphs), with no background and in the theme's text color. A click asks
    // the window, which checks that the pointer is really there. They sit in the top layer (a manual popover), and
    // move into the confirm dialog while it is open, because a modal makes the rest of the page inert.
    const CAPTION_GLYPHS = {
        minimize: "M0 5.5h10",
        maximize: "M.5.5h9v9h-9z",
        restore: "M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z",
        close: "M.5.5l9 9M9.5.5l-9 9",
    };
    let caption = null;

    function makeCaption() {
        const group = document.createElement("div");
        const svg = "http://www.w3.org/2000/svg";
        const buttons = {};

        group.className = "caption-buttons";
        group.popover = "manual";
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", "Window");

        for (const action of ["minimize", "maximize", "close"]) {
            const button = document.createElement("button");
            const icon = document.createElementNS(svg, "svg");
            const path = document.createElementNS(svg, "path");

            button.type = "button";
            button.className = action;
            button.tabIndex = -1;
            icon.setAttribute("viewBox", "0 0 10 10");
            icon.setAttribute("aria-hidden", "true");
            icon.append(path);
            button.append(icon);
            button.addEventListener("click", (event) => {
                if (event.isTrusted) {
                    send({ v: 1, type: "caption", action: button.dataset.action });
                }
            });
            buttons[action] = { button, path };
            group.append(button);
        }

        // A press here is not a press on the bar under it: no drag, no focus change.
        group.addEventListener("mousedown", (event) => {
            event.stopPropagation();
            event.preventDefault();
        });

        return { group, buttons };
    }

    function placeCaption() {
        const wanted =
            frame.buttons === true && frame.side === "right" && frame.width > 0 && frame.height > 0;

        if (!wanted) {
            caption?.group.remove();
            caption = null;

            return;
        }

        caption ??= makeCaption();
        const { group, buttons } = caption;
        const zoom = frame.maximized === true ? "restore" : "maximize";

        group.toggleAttribute("data-inactive", frame.active === false);
        buttons.maximize.button.dataset.action = zoom;
        buttons.maximize.button.setAttribute(
            "aria-label",
            zoom === "restore" ? "Restore" : "Maximize",
        );
        buttons.maximize.path.setAttribute("d", CAPTION_GLYPHS[zoom]);

        for (const action of ["minimize", "close"]) {
            buttons[action].button.dataset.action = action;
            buttons[action].button.setAttribute(
                "aria-label",
                action === "close" ? "Close" : "Minimize",
            );
            buttons[action].path.setAttribute("d", CAPTION_GLYPHS[action]);
        }

        const modal = document.querySelector("dialog[open]");
        const parent = modal?.matches(":modal") ? modal : document.body;

        if (group.parentNode !== parent) {
            parent.append(group);
        }

        if (!group.matches(":popover-open")) {
            group.showPopover();
        }
    }

    // An empty spot of the sidebar or the top bar, or of the band under the window's buttons.
    const DRAG_BARS = ".side, .topbar";
    const DRAG_CONTROLS =
        "a, button, input, select, textarea, label, summary, dialog, [role], [tabindex]";

    document.addEventListener("mousedown", (event) => {
        const target = event.target;

        if (
            event.isTrusted &&
            event.button === 0 &&
            (frame.side === "left" || frame.side === "right") &&
            target instanceof Element &&
            (target.closest(DRAG_BARS) ||
                (target.matches("html, body, .app, main") && event.clientY < frame.height)) &&
            !target.closest(DRAG_CONTROLS) &&
            getSelection()?.isCollapsed !== false
        ) {
            send({ v: 1, type: "drag", x: event.clientX, y: event.clientY, clicks: event.detail });
        }
    });

    Object.defineProperty(window, "desktopSettings", { value: Object.freeze(api) });

    if (webview) {
        webview.addEventListener("message", ({ data }) => receive(data));
    } else {
        Object.defineProperty(window, "__desktopSettingsReceive", { value: receive });
    }

    // ——— Building blocks, drawn as the Electron Settings draws them ———

    function element(tag, text, props = {}) {
        const node = document.createElement(tag);

        if (text) {
            node.textContent = text;
        }

        Object.assign(node, props);

        return node;
    }

    function icon(name, small = true) {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        const use = document.createElementNS("http://www.w3.org/2000/svg", "use");

        svg.setAttribute("class", small ? "i sm" : "i");
        svg.setAttribute("aria-hidden", "true");
        use.setAttribute("href", `#i-${name}`);
        svg.append(use);

        return svg;
    }

    // A button. Its text is its accessible name, so an icon goes before a separate text node.
    function action(label, run, kind = "secondary", glyph) {
        const button = element("button", glyph ? "" : label, {
            type: "button",
            className: kind,
            onclick: run,
        });

        if (glyph) {
            button.append(icon(glyph), document.createTextNode(label));
        }

        return button;
    }

    function setLabel(button, label) {
        const text = [...button.childNodes].find((node) => node.nodeType === 3);

        if (text) {
            text.textContent = label;
        } else {
            button.textContent = label;
        }
    }

    function pill(text = "", tone = "checking") {
        const node = element("span", text, { className: "pill" });

        node.dataset.state = tone;

        return node;
    }

    function setPill(node, text, tone) {
        if (node.textContent !== text) {
            node.textContent = text;
        }

        node.dataset.state = tone;
    }

    function sayError(message = "") {
        const error = $("#error");

        error.hidden = !message;
        error.textContent = message;

        // The banner is at the top of the page: bring it into view from a control further down.
        if (message) {
            error.scrollIntoView?.({ block: "nearest" });
        }
    }

    function saved() {
        const note = $("#saved");

        note.textContent = "Saved";
        clearTimeout(savedTimer);
        savedTimer = setTimeout(() => (note.textContent = ""), 2000);
    }

    async function run(id, data, pendingUI = false) {
        if (pendingUI && busy) {
            return;
        }

        sayError();

        if (pendingUI) {
            busy = true;
            refresh();
        }

        try {
            await api.action(id, data);
        } catch (error) {
            sayError(error.message);
        } finally {
            if (pendingUI) {
                busy = false;
                refresh();
            }
        }
    }

    async function patch(group, key, value) {
        sayError();

        try {
            applyState(await api.patchPreferences({ [group]: { [key]: value } }));
            saved();
        } catch (error) {
            sayError(error.message);
            refresh();
        }
    }

    // The section's title and the one line under it.
    function head(title, text) {
        const node = element("div", "", { className: "section-head" });

        node.append(element("h1", title));

        if (text) {
            node.append(element("p", text));
        }

        return node;
    }

    function cardOf(...children) {
        const node = element("div", "", { className: "card rows" });

        node.append(...children);

        return node;
    }

    function group(text) {
        return element("h4", text, { className: "row-group" });
    }

    function note(text, className = "") {
        return element("p", text, { className: `row-note ${className}`.trim() });
    }

    function rowText(title, description) {
        const text = element("span", "", { className: "row-text" });
        const name = element("strong", title);
        const small = element("small", description ?? "");

        small.hidden = !description;
        text.append(name, small);

        return { text, name, small };
    }

    // A setting row: its name and description on the left, its control on the right. The control's
    // own name is the row's title, so UI Automation and Accessibility find it by that exact name.
    function row(title, description, control, tag = "div") {
        const node = element(tag, "", { className: "row" });
        const text = rowText(title, description);

        if (control && control.tagName !== "BUTTON" && control.tagName !== "SPAN") {
            control.setAttribute("aria-label", title);
        }

        node.append(text.text);

        if (control) {
            node.append(control);
        }

        return { row: node, small: text.small, name: text.name };
    }

    function stackRow(title, description, ...controls) {
        const node = element("div", "", { className: "row stack" });

        node.append(rowText(title, description).text, ...controls);

        return node;
    }

    function options(values, value) {
        const select = element("select");

        for (const [key, label] of values) {
            select.add(new Option(label, key));
        }

        select.value = value;

        return select;
    }

    function switchRow(title, description, groupName, name, disabled = false) {
        const input = element("input", "", {
            type: "checkbox",
            checked: state.preferences[groupName][name],
            disabled,
        });

        input.name = name;
        input.onchange = () => patch(groupName, name, input.checked);

        return { ...row(title, description, input, "label"), input };
    }

    function selectRow(title, description, groupName, name, values, disabled = false) {
        const control = options(values, state.preferences[groupName][name]);

        control.name = name;
        control.disabled = disabled;
        control.onchange = () => patch(groupName, name, control.value);

        return { ...row(title, description, control, "label"), control };
    }

    // A whole number as a plain text field: an Edit to UI Automation and a text field to
    // Accessibility on both systems. It saves when the person leaves it or presses Enter.
    function numberInput(title, groupName, name, min, max) {
        const control = element("input", "", {
            type: "text",
            inputMode: "numeric",
            name,
            maxLength: 5,
            value: state.preferences[groupName][name],
            className: "short",
        });

        control.setAttribute("aria-label", title);

        control.onchange = () => {
            const value = Number(control.value);

            if (!/^\d+$/.test(String(control.value).trim()) || value < min || value > max) {
                sayError(`${title}: enter a whole number from ${min} to ${max}.`);

                return;
            }

            return patch(groupName, name, value);
        };

        return control;
    }

    function numberRow(title, description, groupName, name, min, max) {
        return row(title, description, numberInput(title, groupName, name, min, max), "label");
    }

    // A labelled text field above its control, as in the Electron connect form.
    function field(label, control, className = "") {
        const wrapper = element("label", "", { className: `field ${className}`.trim() });

        control.setAttribute("aria-label", label);
        wrapper.append(element("span", label), control);

        return wrapper;
    }

    // A disclosure. It is a button with aria-expanded, so tests and screen readers can press it.
    function disclosure(title, description, body, { open = false, className = "advanced" } = {}) {
        const wrapper = element("div", "", { className: `disclosure ${className}` });
        const toggle = element("button", "", { type: "button", className: "summary" });
        const label = element("span", "", { className: "summary-text" });

        label.append(element("span", title, { className: "summary-title" }));

        if (description) {
            label.append(element("small", description, { className: "card-description" }));
        }

        toggle.append(label);
        toggle.setAttribute("aria-label", title);
        body.hidden = !open;
        toggle.setAttribute("aria-expanded", String(open));

        toggle.onclick = () => {
            body.hidden = !body.hidden;
            toggle.setAttribute("aria-expanded", String(!body.hidden));
        };

        wrapper.append(toggle, body);

        return { wrapper, toggle, body };
    }

    function advanced(...children) {
        const body = element("div", "", { className: "rows nested" });

        body.append(...children);

        return disclosure("Advanced", "Most people do not change these.", body).wrapper;
    }

    function copyText(text, button, done = "Copied") {
        // WKWebView's custom Settings scheme does not provide the async Clipboard API.
        const area = element("textarea", "", { value: text, readOnly: true, tabIndex: -1 });

        area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
        document.body.append(area);
        let copied = false;

        try {
            area.select();
            copied = document.execCommand("copy");
        } catch {
            // Leave the visible text selectable if the OS blocks clipboard writes.
        } finally {
            area.remove();
            button.focus({ preventScroll: true });
        }

        if (copied) {
            const label = button.textContent;

            setLabel(button, done);
            button.classList.add("done");
            setTimeout(() => {
                setLabel(button, label);
                button.classList.remove("done");
            }, 1600);
        }

        return copied;
    }

    async function confirm(title, message, yes = "Continue", danger = false) {
        const dialog = $("#confirm");
        const accept = dialog.querySelector('button[value="yes"]');

        $("#confirm-title").textContent = title;
        $("#confirm-message").textContent = message;
        accept.textContent = yes;
        accept.className = danger ? "primary danger-fill" : "primary";
        dialog.returnValue = "cancel";
        dialog.showModal();
        placeCaption();

        return new Promise((resolve) =>
            dialog.addEventListener(
                "close",
                () => {
                    placeCaption();
                    resolve(dialog.returnValue === "yes");
                },
                { once: true },
            ),
        );
    }

    // ——— State ———

    function connectionText() {
        const { active } = state.home;

        if (!active) {
            return ["No server open", "checking"];
        }

        const where = active.mode === "local" ? "This computer" : "Another server";

        if (active.status === "reconnecting") {
            return [`Reconnecting · ${where}`, "warn"];
        }

        return [`${active.kind === "preview" ? "Sign-in webpage" : "Connected"} · ${where}`, "ok"];
    }

    // Home's dot in the sidebar: the state of the side the person uses now.
    function homeTone() {
        const { active, local, check } = state.home;

        if (active) {
            return active.status === "reconnecting" ? "warn" : "ok";
        }

        if (local.status === "error" || check?.status === "error") {
            return "error";
        }

        return local.status === "starting" || check?.status === "checking" ? "warn" : "checking";
    }

    function applyState(next) {
        if (!next || (state && next.revision < state.revision)) {
            return;
        }

        const first = !state;

        state = next;
        applyTheme(state.window.theme);

        if (first) {
            card =
                state.home.active?.mode === "remote" ||
                (!state.home.active && state.preferences.home.mode === "remote")
                    ? "remote"
                    : "local";
            remoteDraft = state.preferences.home.remoteAddress;
            $("#version").textContent = `Desktop ${state.version}`;
            content.removeAttribute("aria-busy");
            document.documentElement.dataset.ready = "";
            render();
        }

        const [text, tone] = connectionText();
        const back = $("#back");
        const page = Boolean(state.home.active);

        setPill($("#connection"), text, tone);
        $("#nav-status").dataset.state = homeTone();
        $("#warnings").hidden = !state.warnings.length;
        $("#warnings").textContent = state.warnings.join(" ");
        // With no page, Back stays here and says why. It stays focusable so the reason is heard.
        back.setAttribute("aria-disabled", String(!page));
        back.title = page ? "Back to Pi Pocket (Esc)" : NO_PAGE;

        if (page) {
            $("#back-note").hidden = true;
        }

        refresh();
        listeners.forEach((listener) => listener(state));
    }

    function goBack() {
        if (!state?.home.active) {
            const reason = $("#back-note");

            reason.textContent = NO_PAGE;
            reason.hidden = false;

            return;
        }

        void run("settings.back");
    }

    function showSection(next) {
        const buttons = [...document.querySelectorAll("[data-section]")];

        if (!buttons.some((button) => button.dataset.section === next)) {
            return;
        }

        section = next;
        buttons.forEach((button) => {
            if (button.dataset.section === section) {
                button.setAttribute("aria-current", "page");
            } else {
                button.removeAttribute("aria-current");
            }
        });
        sayError();

        if (state) {
            render();
        }

        if (section === "notifications") {
            // Read the current OS setting. This does not request permission.
            void run("notifications.refresh");
        }
    }

    // ——— Home ———

    function localSettingsPending() {
        const applied = state.home.local.settings;

        return (
            applied &&
            Object.entries(state.preferences.server).some(([key, value]) => applied[key] !== value)
        );
    }

    async function applyLocalSettings() {
        if (
            await confirm(
                "Restart with the saved server settings?",
                "Work on this server will pause. If you chose a different data folder, the app will use that folder without moving any existing data.",
            )
        ) {
            await run("home.local.apply", undefined, true);
        }
    }

    const localLabels = {
        stopped: ["Not running", "checking"],
        starting: ["Starting…", "busy"],
        error: ["Could not start", "error"],
    };

    function localHero() {
        const hero = element("section", "", { className: "hero" });
        const status = pill();
        const address = element("span", "", { className: "mono caption address" });
        const eyebrow = element("div", "", { className: "eyebrow" });
        const title = element("h2", "", { className: "hero-text", id: "local-title" });
        const detail = element("p", "", { className: "hero-sub address" });
        const controls = element("div", "", { className: "actions" });
        const start = action(
            "Start Pi Pocket",
            () => run("home.local.open", undefined, true),
            "primary",
            "play",
        );
        const restart = action("Restart", () =>
            localSettingsPending()
                ? applyLocalSettings()
                : run("home.local.restart", undefined, true),
        );
        const stop = action(
            "Stop",
            async () => {
                if (
                    await confirm(
                        "Stop Pi Pocket on this computer?",
                        "This stops the server started by this app. Work on that server will pause.",
                        "Continue",
                        true,
                    )
                ) {
                    await run("home.local.stop", undefined, true);
                }
            },
            "ghost",
        );

        status.setAttribute("role", "status");
        hero.setAttribute("aria-labelledby", title.id);
        eyebrow.append(status, address);
        const back = action("Back to Pi Pocket", goBack, "primary", "arrow-left");

        controls.append(
            back,
            start,
            restart,
            stop,
            action("Show server log", () => run("local.log"), "ghost"),
            action("Local server settings", () => showSection("server"), "ghost"),
        );
        hero.append(eyebrow, title, detail, controls);

        const update = () => {
            const { local } = state.home;
            const running = local.status === "running";
            const [label, tone] = running
                ? [local.owned ? "Running" : "Running elsewhere", "ok"]
                : localLabels[local.status];
            const heading = {
                stopped: "Pi Pocket on this computer",
                starting: "Starting Pi Pocket…",
                error: "Pi Pocket could not start",
                running: local.owned
                    ? "Running on this computer"
                    : "Already running (console or other launcher)",
            }[local.status];

            setPill(status, label, tone);
            address.textContent = running ? (local.address ?? "") : "";
            title.textContent = heading;
            detail.textContent =
                local.message ||
                (running
                    ? local.owned
                        ? "Quitting the desktop app stops this server. Sessions continue after it starts again."
                        : "Another launcher started this server. This app opens it and leaves it running when you quit."
                    : "Start runs the Pi Pocket server included in this installation, while the app is open.");
            setLabel(start, running ? "Open Pi Pocket" : "Start Pi Pocket");
            start
                .querySelector("use")
                ?.setAttribute("href", running ? "#i-arrow-square-out" : "#i-play");
            start.disabled = busy || local.status === "starting";
            // The page of this server is open: going back is the first action, as in the Electron app.
            back.hidden = state.home.active?.mode !== "local";
            start.className = back.hidden ? "primary" : "secondary";
            stop.hidden = !local.owned || !running;
            const pendingRestart = localSettingsPending();

            setLabel(restart, pendingRestart ? "Restart to apply" : "Restart");
            restart.hidden = !local.verified && !pendingRestart;
            stop.disabled = restart.disabled = busy;
        };

        return { hero, update };
    }

    const checkLabels = {
        checking: ["Checking…", "busy"],
        pocket: ["Detected", "ok"],
        legacy: ["Detected", "ok"],
        preview: ["Sign-in page", "warn"],
        error: ["Not detected", "error"],
    };

    function serverSetupHelp() {
        const builds =
            "https://github.com/vitalNohj/pi-pocket/actions/workflows/desktop-builds.yml";
        const intro = "Already have a server? Go to step 4.";
        const steps = [
            `On the server computer, get the full Windows Setup or macOS package from Desktop builds in the vitalNohj/pi-pocket fork. Choose a successful push run on desktop-native. Unzip the installer artifact (not the app-only update): ${builds}`,
            "Install for your own account. Windows needs the Microsoft Edge WebView2 Runtime for Desktop Settings. Full Windows Setup installs the bundled Runtime if it is missing.",
            "On the server computer, open Pi Pocket (console). Choose Local network on a trusted LAN, or Tailscale Serve for private HTTPS on a configured tailnet. Keep the console open.",
            "On this computer, go to Desktop Settings → Home → Another server. Enter the server's HTTP or HTTPS address, with its port and entry path if needed. Select Check, then Connect. Sign in in the app. Do not put a sign-in link in the Server address field.",
        ];
        const updates =
            "These are unsigned test builds. Desktop Settings → Updates updates only the desktop app from the fork. Use the server's own Menu → Update Pi Pocket to update the server.";
        const text = [intro, ...steps.map((step, index) => `${index + 1}. ${step}`), updates].join(
            "\n\n",
        );
        const status = element("p", "", { className: "caption", role: "status" });
        const list = element("ol", "", { className: "steps" });
        const copy = action("Copy setup steps", () => {
            status.textContent = copyText(text, copy)
                ? "Setup steps copied."
                : "Could not copy. Select the steps and copy them with Ctrl+C or ⌘C.";
        });
        const link = element("div", "", { className: "command" });
        const copyLink = action("Copy", () => copyText(builds, copyLink), "ghost small");
        const body = element("div", "", { className: "rows" });
        const buttons = element("div", "", { className: "actions" });

        link.append(element("code", builds), copyLink);
        list.append(
            ...steps.map((step, index) => {
                const item = element("li");

                item.append(element("span", index ? step : step.replace(`: ${builds}`, ".")));

                if (!index) {
                    item.append(link);
                }

                return item;
            }),
        );
        buttons.append(
            copy,
            action("Pi Pocket on GitHub", () => run("help.repository"), "secondary"),
            action("Documentation", () => run("help.documentation"), "ghost"),
            action("Open Runner settings", () => showSection("runner"), "ghost"),
        );
        body.append(
            note(intro),
            list,
            note(updates),
            note("To run sessions on this computer for a server, link a runner separately."),
            buttons,
            status,
        );

        const help = disclosure("Get the Server", "Set up Pi Pocket on another computer.", body, {
            className: "card get",
        });

        // A second press closes the steps and leaves the address draft as it was.
        help.toggle.addEventListener("click", () => {
            status.textContent = "";
        });

        return help.wrapper;
    }

    function remoteHero() {
        const hero = element("section", "", { className: "hero" });
        const status = pill();
        const address = element("span", "", { className: "mono caption address" });
        const eyebrow = element("div", "", { className: "eyebrow" });
        const title = element("h2", "", { className: "hero-text", id: "connection-title" });
        const formCard = element("div", "", { className: "card panel" });
        const detail = element("p", "", { className: "muted small address", role: "status" });
        const format = element("div", "", { className: "mode", role: "radiogroup" });
        const fullChoice = element("input", "", { type: "radio", name: "format", checked: true });
        const partsChoice = element("input", "", { type: "radio", name: "format" });
        const entry = element("input", "", {
            type: "url",
            value: remoteDraft,
            placeholder: "https://pocket.example.com",
            maxLength: 2048,
            spellcheck: false,
        });
        const full = element("div", "", { className: "fields" });
        const scheme = options(
            [
                ["https", "https"],
                ["http", "http"],
            ],
            "https",
        );
        const host = element("input", "", {
            type: "text",
            spellcheck: false,
            maxLength: 256,
            placeholder: "127.0.0.1",
        });
        const port = element("input", "", {
            type: "text",
            inputMode: "numeric",
            maxLength: 5,
            placeholder: "8787",
        });
        const path = element("input", "", {
            type: "text",
            placeholder: "/",
            maxLength: 1024,
            spellcheck: false,
        });
        const parts = element("div", "", { className: "fields", hidden: true });
        const invalid = element("p", "", { className: "error small", role: "alert", hidden: true });
        const controls = element("div", "", { className: "actions" });
        const check = action("Check", () => submit("home.check"));
        const connect = action("Connect", () => submit("home.connect"), "primary");
        const retry = action("Retry now", () => run("home.retry", undefined, true));
        const preview = action("Open webpage anyway", async () => {
            const draft = remoteDraft;

            if (
                await confirm(
                    "Open this webpage?",
                    `Pi Pocket could not verify ${draft}. Open it to sign in without desktop page actions.`,
                )
            ) {
                await run("home.preview", { address: draft }, true);
            }
        });
        const shortcut = element("p", "", { className: "muted small" });
        const backRow = element("div", "", { className: "actions" });

        backRow.append(action("Back to Pi Pocket", goBack, "primary", "arrow-left"));
        format.setAttribute("aria-label", "Address format");

        for (const [input, label] of [
            [fullChoice, "Full address"],
            [partsChoice, "Host and port"],
        ]) {
            const option = element("label");

            option.append(input, ` ${label}`);
            format.append(option);
            input.onchange = showFormat;
        }

        // Live validation, as in the Electron form: say what is wrong before Check or Connect.
        function problem() {
            if (!remoteDraft) {
                return "Enter the server address.";
            }

            if (!/^https?:\/\//i.test(remoteDraft)) {
                return "Start the address with http:// or https://.";
            }

            try {
                const url = new URL(remoteDraft);

                if (url.username || url.password) {
                    return "Remove the user name and password from the address.";
                }

                if (url.search || url.hash) {
                    return "Use the server address, not a sign-in link.";
                }
            } catch {
                return "Enter a valid address, for example https://pocket.example.com.";
            }

            return "";
        }

        let touched = false;

        function submit(id) {
            touched = true;

            if (problem()) {
                refresh();
                (partsChoice.checked ? host : entry).focus();

                return;
            }

            return run(id, { address: remoteDraft }, true);
        }

        function fromParts() {
            const name = host.value.trim();
            const bracketed = name.includes(":") && !name.startsWith("[") ? `[${name}]` : name;

            remoteDraft = name
                ? `${scheme.value}://${bracketed}${port.value ? `:${port.value}` : ""}${path.value ? `/${path.value.replace(/^\/+/, "")}` : ""}`
                : "";
            entry.value = remoteDraft;
            refresh();
        }

        function showFormat() {
            full.hidden = !fullChoice.checked;
            parts.hidden = !full.hidden;

            if (full.hidden) {
                try {
                    const url = new URL(remoteDraft);

                    scheme.value = url.protocol.slice(0, -1);
                    host.value = url.hostname;
                    port.value = url.port;
                    path.value = url.pathname === "/" ? "" : url.pathname;
                } catch {
                    /* Keep the draft until the person enters the parts. */
                }
            }
        }

        entry.oninput = () => {
            remoteDraft = entry.value.trim();
            refresh();
        };

        for (const control of [entry, host, port, path]) {
            control.onkeydown = (event) => {
                if (event.key === "Enter") {
                    void submit("home.connect");
                }
            };
        }

        for (const control of [scheme, host, port, path]) {
            control.oninput = fromParts;
        }

        full.append(field("Server address", entry, "grow"));
        parts.append(
            field("Protocol", scheme, "narrow"),
            field("Host", host, "grow"),
            field("Port", port, "narrow"),
            field("Path", path, "grow"),
        );
        controls.append(check, retry, connect, preview);
        shortcut.textContent = `Open Desktop Settings from the ${state.platform === "macos" ? "π status menu" : "tray menu"}, the page’s right-click menu, or ${state.platform === "macos" ? "⌘\u00a0+\u00a0comma" : "Ctrl\u00a0+\u00a0comma"}.`;
        formCard.append(detail, format, full, parts, invalid, controls, shortcut);
        hero.setAttribute("aria-labelledby", title.id);
        eyebrow.append(status, address);
        hero.append(
            eyebrow,
            title,
            element(
                "p",
                "Use the address you open in a browser, not a model API address. Then sign in inside the app as you would in a browser.",
                { className: "hero-sub" },
            ),
            backRow,
            formCard,
        );

        const update = () => {
            const { home, preferences } = state;
            const draft = remoteDraft.replace(/\/$/, "");
            let normalized = draft;

            try {
                normalized = new URL(draft).href.replace(/\/$/, "");
            } catch {
                /* An unfinished address. */
            }

            const same = (candidate) => candidate?.replace(/\/$/, "") === normalized;
            const current = home.active?.mode === "remote" ? home.active : null;
            const match = same(home.check?.address) ? home.check : null;
            const open = current && same(current.address) && current.status !== "reconnecting";
            const issue = problem();

            if (open) {
                setPill(status, current.kind === "preview" ? "Sign-in webpage" : "Connected", "ok");
            } else if (current?.status === "reconnecting" && same(current.address)) {
                setPill(status, "Reconnecting", "warn");
            } else if (match) {
                setPill(status, ...checkLabels[match.status]);
            } else {
                setPill(status, current ? "Disconnected" : "Not connected", "checking");
            }

            address.textContent = current?.address ?? "";
            title.textContent = open
                ? "Connected to your Pi Pocket server"
                : "Connect to your Pi Pocket server";
            detail.textContent =
                match?.message ||
                (current && same(current.address)
                    ? current.message
                    : "Enter the HTTP or HTTPS address of an existing Pi Pocket server.");
            invalid.textContent = touched && draft ? issue : "";
            invalid.hidden = !invalid.textContent;
            check.disabled = connect.disabled = !draft || busy;
            setLabel(
                check,
                busy && match?.status === "checking" && !current ? "Checking…" : "Check",
            );
            backRow.hidden = !open;
            connect.disabled ||= Boolean(open);
            connect.title = open ? "Already open at this address. Use Back to Pi Pocket." : "";
            preview.hidden = match?.status !== "preview";
            preview.disabled = retry.disabled = busy;
            retry.hidden = !(
                (current?.status === "reconnecting" && same(current.address)) ||
                (!current && match?.status === "error" && same(preferences.home.remoteAddress))
            );
        };

        entry.addEventListener("blur", () => {
            touched = Boolean(remoteDraft);
            update();
        });

        return { hero, update };
    }

    function choiceCard(mode, name, glyph, description) {
        const button = element("button", "", { type: "button", className: "choice-card" });
        const choice = element("span", "", { className: "choice" });
        const top = element("span", "", { className: "choice-head" });
        const status = pill();
        const error = element("small", "", { className: "choice-error", hidden: true });

        // A plain button, so UI Automation and Accessibility press it by name on both systems.
        button.setAttribute("aria-label", name);

        if (card === mode) {
            button.setAttribute("aria-current", "true");
        }

        top.append(element("strong", name), status);
        choice.append(top, element("small", description), error);
        button.append(icon(glyph, false), choice);

        button.onclick = () => {
            card = mode;
            sayError();
            render();
        };

        return { button, status, error };
    }

    function tile(name, glyph, target) {
        const button = element("button", "", { type: "button", className: "tile" });
        const top = element("span", "", { className: "tile-head" });
        const status = pill();
        const text = element("small");

        button.setAttribute("aria-label", `${name} settings`);
        top.append(icon(glyph), status);
        button.append(top, element("strong", name), text);
        button.onclick = () => showSection(target);

        return { button, status, text };
    }

    function runnerTone(runner) {
        return runner.working || runner.status === "connected"
            ? "ok"
            : ["error", "unavailable", "ended"].includes(runner.status)
              ? "error"
              : ["offline", "retrying", "connecting"].includes(runner.status)
                ? "warn"
                : "checking";
    }

    const updateTones = {
        current: "ok",
        available: "warn",
        ready: "warn",
        staged: "warn",
        failed: "error",
        checking: "busy",
        verifying: "busy",
        staging: "busy",
    };

    function home() {
        const local = card === "local" ? localHero() : null;
        const remote = card === "remote" ? remoteHero() : null;
        const where = element("section", "", { className: "where-section" });
        const choices = element("div", "", { className: "where", role: "group" });
        const here = choiceCard(
            "local",
            "This computer",
            "desktop",
            "Run the server here, while the app is open.",
        );
        const there = choiceCard(
            "remote",
            "Another server",
            "globe",
            "Connect to Pi Pocket on another computer.",
        );
        const tiles = element("section", "", { className: "tiles" });
        const runner = tile("Runner", "terminal-window", "runner");
        const updates = tile("Updates", "arrows-clockwise", "updates");
        const dictation = tile("Dictation", "microphone", "dictation");
        const banner = element("div", "", { className: "banner", role: "alert", hidden: true });

        choices.setAttribute("aria-label", "Where Pi Pocket runs");
        tiles.setAttribute("aria-label", "At a glance");
        choices.append(here.button, there.button);
        where.append(
            element("h2", "Where Pi Pocket runs", { className: "group-heading" }),
            choices,
        );
        tiles.append(runner.button, updates.button, dictation.button);
        content.append(
            banner,
            (local ?? remote).hero,
            where,
            ...(remote ? [serverSetupHelp()] : []),
            tiles,
        );

        refresh = () => {
            const { home: status, runner: runnerState, dictation: speech } = state;
            const localState = status.local;
            const active = status.active;
            const check = status.check;

            (local ?? remote).update();

            if (localState.status === "running") {
                setPill(here.status, localState.owned ? "Running" : "Running elsewhere", "ok");
            } else {
                setPill(here.status, ...localLabels[localState.status]);
            }

            here.error.textContent =
                localState.status === "error" ? (localState.message ?? "") : "";
            here.error.hidden = !here.error.textContent;

            if (active?.mode === "remote") {
                setPill(
                    there.status,
                    active.status === "reconnecting" ? "Reconnecting" : "Connected",
                    active.status === "reconnecting" ? "warn" : "ok",
                );
            } else if (check) {
                setPill(there.status, ...checkLabels[check.status]);
            } else {
                setPill(there.status, "Not connected", "checking");
            }

            there.error.textContent = check?.status === "error" ? (check.message ?? "") : "";
            there.error.hidden = !there.error.textContent;

            banner.textContent =
                active?.status === "reconnecting"
                    ? `Pi Pocket lost the connection to ${active.address}. It tries again on its own; Retry now tries at once.`
                    : "";
            banner.hidden = !banner.textContent;

            setPill(
                runner.status,
                runnerState.working ? "Working" : runnerState.label,
                runnerTone(runnerState),
            );
            runner.text.textContent = runnerState.linked
                ? `Linked to ${runnerState.server}`
                : "Let a server use this computer’s files and commands.";

            const update = state.updates;

            setPill(
                updates.status,
                updateLabels[update.status],
                updateTones[update.status] ?? "checking",
            );
            updates.text.textContent = `Desktop ${state.version}${update.latest && update.latest !== state.version ? ` · newest ${update.latest}` : ""}`;

            const model = speech.models?.find(({ id }) => id === speech.selected);
            const unavailable = speech.status !== "available";

            setPill(
                dictation.status,
                unavailable ? "Unavailable" : model ? "Ready" : "No model",
                unavailable ? "error" : model ? "ok" : "warn",
            );
            dictation.text.textContent = unavailable
                ? (speech.message ?? "Speech models are not available.")
                : model
                  ? `${model.name}${state.preferences.dictation.anywhere ? " · in any app" : ""}`
                  : "Download a speech model to dictate.";
        };
    }

    // ——— Server ———

    function localServerSettings() {
        const port = element("input", "", {
            type: "text",
            inputMode: "numeric",
            maxLength: 6,
            value: state.preferences.server.port,
            className: "short",
        });
        const exposure = options(
            [
                ["local", "This device only"],
                ["lan", "Local network"],
                ["tailscale", "Tailscale"],
                ["cloudflare", "Cloudflare Tunnel"],
            ],
            state.preferences.server.access,
        );
        const status = element("p", "", { className: "row-note", role: "status" });
        const pickers = [];

        const folder = (key, label, buttonLabel, description) => {
            const input = element("input", "", {
                type: "text",
                spellcheck: false,
                maxLength: 2048,
                value: state.preferences.server[key],
                placeholder: key === "cwd" ? "Your home folder" : "The default data folder",
            });
            const pick = action(buttonLabel, async () => {
                if (busy) {
                    return;
                }

                sayError();
                busy = true;
                refresh();

                try {
                    const chosen = await api.action("server.pickFolder", {
                        kind: key,
                        folder: input.value,
                    });

                    if (chosen !== null) {
                        input.value = chosen;
                    }
                } catch (error) {
                    sayError(error.message);
                } finally {
                    busy = false;
                    refresh();
                }
            });
            const line = element("div", "", { className: "path-field" });

            input.setAttribute("aria-label", label);
            input.oninput = () => refresh();
            line.append(input, pick);
            pickers.push(pick);

            return { input, row: stackRow(label, description, line) };
        };

        const sessionFolder = folder(
            "cwd",
            "Default session folder",
            "Choose session folder…",
            "New sessions start here.",
        );
        const dataFolder = folder(
            "data",
            "Data folder",
            "Choose data folder…",
            "Where the server keeps sessions and settings. Changing it does not move them.",
        );
        const draft = () => ({
            cwd: sessionFolder.input.value,
            data: dataFolder.input.value,
            port: /^\d{1,5}$/.test(port.value) ? Number(port.value) : NaN,
            access: exposure.value,
        });
        const portError = element("small", "", { className: "error", role: "alert" });
        const save = action(
            "Save local settings",
            async () => {
                if (busy) {
                    return;
                }

                sayError();

                const settings = draft();

                if (
                    !Number.isInteger(settings.port) ||
                    settings.port < 1 ||
                    settings.port > 65535
                ) {
                    sayError("Enter a whole port number between 1 and 65535.");
                    port.focus();

                    return;
                }

                busy = true;
                refresh();

                try {
                    applyState(await api.patchPreferences({ server: settings }));
                    saved();
                } catch (error) {
                    sayError(error.message);
                } finally {
                    busy = false;
                    refresh();
                }
            },
            "primary",
        );
        const restart = action("Restart to apply", applyLocalSettings, "primary");
        const actions = element("div", "", { className: "actions" });
        const scope = row("Who can connect", "", exposure, "label");
        const portRow = row("Port", "", port, "label");
        const restartRow = row(
            "Restart to apply changes",
            "Sessions continue after the server restarts.",
            restart,
        );

        portRow.small.replaceWith(portError);
        actions.append(
            save,
            action("Go to Home", () => showSection("home"), "ghost"),
            action("Show server log", () => run("local.log"), "ghost"),
        );
        port.oninput = exposure.onchange = () => refresh();

        content.append(
            element("h3", "This computer", { className: "group-heading" }),
            cardOf(
                restartRow.row,
                sessionFolder.row,
                scope.row,
                portRow.row,
                dataFolder.row,
                status,
                actions,
                note("Use Pi Pocket’s own menu to update the server."),
            ),
        );

        return () => {
            const local = state.home.local;
            const settings = draft();
            const dirty = Object.entries(settings).some(
                ([key, value]) => state.preferences.server[key] !== value,
            );
            const locked = busy || local.status === "starting";

            scope.small.textContent = {
                local: "Only this computer can connect.",
                lan: "Devices on your network can reach this server over HTTP.",
                tailscale:
                    "Devices on your tailnet can reach this server. Tailscale must be connected on this computer.",
                cloudflare:
                    "The tunnel gives your server a public HTTPS address. Install cloudflared first. Check the tunnel in Pi Pocket → Access.",
            }[exposure.value];
            scope.small.hidden = false;
            portError.textContent =
                port.value &&
                (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535)
                    ? "Use a whole number from 1 to 65535."
                    : "";
            status.textContent =
                local.status === "starting"
                    ? "Starting Pi Pocket…"
                    : local.status === "running" && !local.owned
                      ? "Another launcher owns this server. Saved settings apply only when this app starts its own server."
                      : localSettingsPending()
                        ? "Restart the server to use the saved settings."
                        : local.message ||
                          (local.status === "running"
                              ? `Running at ${local.address}`
                              : "Saved settings take effect the next time this app starts the server.");
            save.disabled = locked || !dirty;
            restartRow.row.hidden = !localSettingsPending();
            restart.disabled = locked || dirty;

            for (const control of [
                port,
                exposure,
                sessionFolder.input,
                dataFolder.input,
                ...pickers,
            ]) {
                control.disabled = locked;
            }
        };
    }

    function remoteServerSettings() {
        const origins = element("textarea", "", {
            rows: 3,
            value: state.preferences.home.allowedOrigins.join("\n"),
            spellcheck: false,
            placeholder: "https://login.example.com",
        });

        origins.setAttribute("aria-label", "Other allowed sign-in origins");
        origins.onchange = () =>
            patch("home", "allowedOrigins", origins.value.trim().split(/\s+/).filter(Boolean));

        const panel = cardOf(
            switchRow(
                "Connect at startup",
                "Open the saved server when the app starts.",
                "home",
                "connectAtStartup",
            ).row,
            stackRow(
                "Other allowed sign-in origins",
                "One per line. Check or connect again to use a changed list.",
                origins,
            ),
            note(
                `Sign in inside the app as you would in a browser. Plain HTTP on another computer does not support the web microphone.${state.platform === "macos" ? " Allow Local Network access to connect to a server on your network." : ""}`,
            ),
            advanced(
                numberRow(
                    "Seconds between checks",
                    "0 turns off health checks.",
                    "home",
                    "healthInterval",
                    0,
                    300,
                ).row,
                numberRow(
                    "Failed checks before reconnecting",
                    "",
                    "home",
                    "failureThreshold",
                    1,
                    10,
                ).row,
                numberRow(
                    "Maximum delay (seconds)",
                    "The longest wait between retries.",
                    "home",
                    "maxBackoff",
                    1,
                    300,
                ).row,
                numberRow("Probe timeout (seconds)", "", "home", "probeTimeout", 1, 30).row,
            ),
        );

        content.append(element("h3", "Another server", { className: "group-heading" }), panel);

        return () => refreshControls(panel, "home");
    }

    function server() {
        content.append(
            head(
                "Server",
                card === "local"
                    ? "Pi Pocket on this computer. Settings for Another server follow."
                    : "Your connection to another server. Settings for this computer follow.",
            ),
        );

        // The side in use comes first, as Home shows it.
        const parts =
            card === "local"
                ? [localServerSettings(), remoteServerSettings()]
                : [remoteServerSettings(), localServerSettings()];

        refresh = () => parts.forEach((update) => update());
    }

    // ——— Runner ———

    function runnerCard() {
        const status = rowText("", "");
        const statusRow = element("div", "", { className: "row" });
        const buttons = element("span", "", { className: "buttons" });
        const identity = element("p", "", { className: "row-note address" });
        const help = note("");
        const source = note("");
        let pendingAction = false;
        let editLink = false;
        let editedAddress = false;

        status.text.setAttribute("role", "status");

        const stopWarning = () =>
            `${state.runner.working ? "The runner is working now. " : ""}Stopping the runner can interrupt commands. Its background tasks stop even when the runner is idle.`;
        const mayStop = () => state.runner.running || state.runner.status === "retrying";

        async function perform(id, data, title, warning, danger = false) {
            if (pendingAction || state.runner.busy) {
                return;
            }

            pendingAction = true;
            sayError();
            refresh();

            try {
                if (!title || (await confirm(title, warning, "Continue", danger))) {
                    await api.action(id, { ...data, confirmed: Boolean(title) });

                    if (id === "runner.link" || id === "runner.unlink") {
                        editLink = editedAddress = false;
                    }
                }
            } catch (error) {
                sayError(error.message);
            } finally {
                pendingAction = false;
                refresh();
            }
        }

        const enable = action(
            "Enable runner",
            () => {
                const enabled = !state.runner.enabled;
                const stops = !enabled && mayStop();

                return perform(
                    "runner.enable",
                    { enabled },
                    stops ? "Disable the runner?" : "",
                    stops ? stopWarning() : "",
                );
            },
            "primary",
        );
        const reconnect = action("Reconnect", () =>
            perform("runner.reconnect", {}, "Reconnect the runner?", stopWarning()),
        );
        const unlink = action(
            "Unlink",
            () =>
                perform(
                    "runner.unlink",
                    {},
                    "Unlink this computer?",
                    `${mayStop() ? `${stopWarning()} ` : ""}This removes the link from this app only. To cancel this computer’s key, also remove it in Menu → Access → Settings on the server.`,
                    true,
                ),
            "secondary danger",
        );
        const relink = action("Link again", () => {
            editLink = !editLink;
            clearLink();
            refresh();
        });

        buttons.append(enable, reconnect, relink, unlink);
        statusRow.append(status.text, buttons);

        const form = element("form", "", { autocomplete: "off" });
        const fields = element("fieldset", "", { className: "plain" });
        const address = element("input", "", {
            type: "url",
            name: "runnerServer",
            maxLength: 2048,
            required: true,
            spellcheck: false,
            placeholder: "https://pocket.example.com",
        });
        const code = element("input", "", {
            type: "password",
            name: "runnerCode",
            maxLength: 32,
            required: true,
            spellcheck: false,
            placeholder: "XXXX-XXXX-XXXX",
        });
        const allowHttp = element("input", "", { type: "checkbox" });
        const trusted = element("input", "", { type: "checkbox", required: true });
        const link = element("button", "Link", { type: "submit", className: "primary" });
        const inputs = element("div", "", { className: "fields" });
        const linkActions = element("div", "", { className: "actions" });

        function clearLink() {
            code.value = "";
            allowHttp.checked = trusted.checked = false;
        }

        address.oninput = () => {
            editedAddress = true;
        };

        inputs.append(
            field("Runner server address", address, "grow"),
            field("One-time code", code, "grow"),
        );
        linkActions.append(link);
        fields.append(
            element("legend", "Link this computer", { className: "row-group" }),
            note(
                "Sessions from this server can run commands and change files as your OS user. There is no sandbox. Link only to a server you trust.",
                "security-note",
            ),
            row("I trust this server", "Required before you link.", trusted, "label").row,
            inputs,
            row("Allow plain HTTP", "For this link only, on trusted networks.", allowHttp, "label")
                .row,
            linkActions,
        );
        form.append(fields);

        form.onsubmit = async (event) => {
            event.preventDefault();
            const data = {
                server: address.value,
                code: code.value,
                allowHttp: allowHttp.checked,
                trusted: trusted.checked,
            };
            const replace = mayStop();

            clearLink();
            await perform(
                "runner.link",
                data,
                replace ? "Replace the runner link?" : "",
                replace ? stopWarning() : "",
            );
        };

        const logText = element("pre");
        const noLog = note("No runner messages yet.");
        const logBody = element("div");
        let lastLog;

        logBody.append(noLog, logText);

        const log = disclosure("Runner log", "", logBody, { className: "log" });
        const linkedNote = note(
            "This computer trusts its server fully: sessions run commands as your user here, not in a sandbox.",
            "security-note",
        );

        content.append(
            head("Runner", "Let your server use this computer’s files and commands."),
            cardOf(
                note(
                    "The agent, models, API keys, and history stay on the server. The runner works while this app is open, including in the tray.",
                ),
                statusRow,
                identity,
                linkedNote,
                form,
                log.wrapper,
                help,
                source,
            ),
        );

        refresh = () => {
            const { runner, home: homeState } = state;
            const locked = pendingAction || runner.busy || runner.status === "checking";
            const ended = runner.status === "ended";
            const canStart = runner.linked && !ended && runner.status !== "unavailable";
            const working = runner.workingFolders;

            status.name.textContent = runner.label;
            status.small.textContent = [
                runner.working ? `${working} working ${working === 1 ? "folder" : "folders"}` : "",
                runner.message ||
                    (runner.status === "disabled"
                        ? "Enable the runner to let the linked server use this computer while Pi Pocket is open."
                        : ""),
            ]
                .filter(Boolean)
                .join(" · ");
            status.small.hidden = !status.small.textContent;
            identity.textContent = runner.linked ? `${runner.name} · ${runner.server}` : "";
            identity.hidden = linkedNote.hidden = !runner.linked;
            setLabel(enable, runner.enabled ? "Disable runner" : "Enable runner");
            enable.className = runner.enabled ? "secondary" : "primary";
            enable.hidden = reconnect.hidden = unlink.hidden = !runner.linked;
            relink.hidden = !runner.linked || ended;
            setLabel(relink, editLink ? "Cancel link again" : "Link again");
            enable.disabled = locked || (!canStart && !runner.enabled);
            reconnect.disabled = locked || !canStart || !runner.enabled;
            unlink.disabled = relink.disabled = locked;
            buttons.hidden = !runner.linked;
            form.hidden = runner.status === "checking" || (runner.linked && !ended && !editLink);
            fields.disabled = locked || runner.status === "unavailable";
            link.textContent = runner.linked ? "Replace link" : "Link";
            help.textContent = runner.linked
                ? "On the linked server, see Menu → Access → By computer. To replace the link and keep the server’s settings for this computer, choose Link again in Access → Settings."
                : "On the server, open Menu → Access → By computer → Link a computer to get a one-time code.";
            source.textContent = runner.source ? `Bundled runner source: ${runner.source}` : "";
            source.hidden = !runner.source;

            if (!editedAddress) {
                const active = homeState.active;
                const candidate =
                    runner.server ||
                    (active?.kind !== "preview" && active?.status === "connected"
                        ? active.address
                        : "");

                // Do not offer a sign-in page or URL with a credential, query, or fragment.
                address.value = /^https?:\/\/[^/@?#]+(?:\/[^?#]*)?$/i.test(candidate)
                    ? candidate
                    : "";
            }

            const entries = runner.log ?? [];
            const text = entries.join("\n");

            if (text !== lastLog) {
                lastLog = text;
                logText.textContent = text;
                logText.hidden = noLog.hidden === false && !entries.length;
                noLog.hidden = entries.length > 0;
            }
        };
    }

    // ——— Updates ———

    const updateLabels = {
        disabled: "App updates are off",
        unavailable: "No build available",
        idle: "Not checked yet",
        checking: "Checking for updates…",
        current: "Up to date",
        available: "Update available",
        opening: "Opening the download link…",
        downloading: "Downloading in your browser",
        selecting: "Downloading in your browser",
        verifying: "Verifying the installer…",
        ready: "Ready to apply",
        staging: "Staging the update…",
        staged: "Update ready - restart to apply",
        failed: "Update failed",
    };

    function updates() {
        const status = rowText("", "");
        const statusRow = element("div", "", { className: "row" });
        const buttons = element("span", "", { className: "buttons" });
        const check = action("Check now", () => run("updates.check"));
        const download = action("Download", () => run("updates.download"), "primary");
        const apply = action("Apply", () => run("updates.apply"), "primary");
        const select = action("Select installer…", () => run("updates.selectInstaller"), "primary");
        const progress = element("div", "", { className: "progress indeterminate" });
        const versions = row("Desktop app", "", null);
        const startup = switchRow(
            "Check for app updates at startup",
            "Look for a newer desktop build each time the app starts.",
            "updates",
            "checkAtStartup",
        );
        const instructions = {
            available: "Download opens GitHub in your browser. This is an unsigned test build.",
            downloading:
                "Sign in to GitHub if asked. After the download finishes, select the installer here.",
            selecting: "Select the installer that you downloaded from GitHub.",
            verifying: "Checking the size and SHA-256 against the GitHub build.",
            ready: "The size and SHA-256 match. Apply stages the update without closing Pi Pocket.",
            staged: "Quit Pi Pocket and open it again to install the update.",
        };

        progress.append(element("div"));
        status.text.setAttribute("role", "status");
        buttons.append(download, select, apply, check);
        statusRow.append(status.text, buttons);
        content.append(
            head(
                "Updates",
                "Keep the desktop app up to date. The server updates itself from its own menu. This does not update the runner.",
            ),
            cardOf(statusRow, progress, versions.row, startup.row),
        );

        refresh = () => {
            const update = state.updates;
            const phase = update.status;
            const message = update.message || instructions[phase] || "";
            const working = ["checking", "opening", "selecting", "verifying", "staging"].includes(
                phase,
            );

            if (status.name.textContent !== updateLabels[phase]) {
                status.name.textContent = updateLabels[phase];
            }

            if (status.small.textContent !== message) {
                status.small.textContent = message;
            }

            status.small.hidden = !message;
            status.small.classList.toggle("error", phase === "failed");
            versions.small.textContent = `This version: ${state.version} · Newest build: ${update.latest ?? "—"}`;
            versions.small.hidden = false;
            progress.hidden = !working;
            check.disabled = working || ["disabled", "ready", "staged"].includes(phase);
            download.hidden = phase !== "available";
            apply.hidden = phase !== "ready";
            select.hidden = !["downloading", "selecting", "verifying"].includes(phase);
            select.disabled = phase !== "downloading";
            startup.input.disabled = phase === "disabled";
        };
    }

    // ——— Theme ———

    // The palette fields that name a web app token (`window/host.js` sends them), by token.
    const CONTROL_TOKENS = [
        ["body", "--body"],
        ["muted", "--muted"],
        ["card", "--card"],
        ["card2", "--card-2"],
        ["raised", "--raised"],
        ["accentFill", "--accent-fill"],
        ["accentInk", "--accent-ink"],
        ["focusRing", "--focus-ring"],
    ];
    const PALETTE_TOKENS = [
        "--desk",
        "--bg",
        "--text",
        "--accent",
        ...CONTROL_TOKENS.map(([, token]) => token),
    ];

    // The palette the native host remembers for the open server: Settings uses the same colors.
    function applyTheme(theme) {
        const root = document.documentElement;
        const site = forcedColors.matches ? null : theme;
        const colors = ["background", "panel", "text", "accent"];
        const valid =
            site && colors.every((key) => /^#[0-9a-f]{6}$/i.test(site[key] ?? "")) ? site : null;

        root.dataset.theme = (site?.dark ?? systemDark.matches) ? "dark" : "light";

        for (const name of PALETTE_TOKENS) {
            root.style.removeProperty(name);
        }

        if (valid) {
            root.dataset.palette = "";
            root.style.setProperty("--desk", valid.background);
            root.style.setProperty("--bg", valid.panel);
            root.style.setProperty("--text", valid.text);
            root.style.setProperty("--accent", valid.accent);
            root.style.setProperty("--accent-ink", ink(valid.accent));

            // The web app's own control colors, when the page sent them; settings.css derives the rest.
            for (const [field, token] of CONTROL_TOKENS) {
                if (/^#[0-9a-f]{6}$/i.test(valid[field] ?? "")) {
                    root.style.setProperty(token, valid[field]);
                }
            }
        } else {
            delete root.dataset.palette;
        }

        // The native window draws its buttons and frame to match, and paints the band under its own buttons
        // (captionButtons "system") in this page's ground: --desk, from the server's palette or settings.css.
        const desk = (valid?.background ?? getComputedStyle(root).getPropertyValue("--desk"))
            .trim()
            .toLowerCase();

        try {
            send({
                v: 1,
                type: "chrome",
                dark: root.dataset.theme === "dark",
                ...(/^#[0-9a-f]{6}$/.test(desk) ? { desk } : {}),
            });
        } catch {
            // The window is closing.
        }
    }

    // Dark text on a light accent, light text on a dark one.
    function ink(hex) {
        const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
        const linear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        const light = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

        return light > 0.4 ? "#111111" : "#ffffff";
    }

    for (const query of [systemDark, forcedColors]) {
        query.addEventListener("change", () => applyTheme(state?.window.theme));
    }

    applyTheme(null);

    function refreshControls(panel, groupName) {
        for (const input of panel.querySelectorAll("input[name], select[name]")) {
            const value = state.preferences[groupName][input.name];

            if (value === undefined) {
                continue;
            }

            if (input.type === "checkbox") {
                input.checked = value;
            } else if (input !== document.activeElement) {
                // A native status update must not replace a value as the user types it.
                input.value = value;
            }
        }
    }

    // ——— Window ———

    function describeShortcut(shortcut) {
        return shortcut
            .replace("Meta", state.platform === "macos" ? "Cmd" : "Win")
            .replace("Alt", state.platform === "macos" ? "Option" : "Alt");
    }

    function recordedShortcutKey(event) {
        if (state.platform === "macos") {
            const physical = event.code.match(/^(?:Key([A-Z])|Digit(\d))$/);

            return physical?.[1] ?? physical?.[2];
        }

        if (/^[a-zA-Z]$/.test(event.key)) {
            return event.key.toUpperCase();
        }

        // WebView2 gives the Windows virtual key for the number row, even when key is punctuation.
        // Do not use the physical position or turn a number pad digit into a number row binding.
        const { keyCode } = event;

        return keyCode >= 0x30 && keyCode <= 0x39 ? String.fromCharCode(keyCode) : undefined;
    }

    function windowOptions() {
        const mac = state.platform === "macos";
        let settingLogin = false;
        let recording = false;
        const login = element("input", "", { type: "checkbox", name: "launchAtLogin" });
        const launch = row(
            "Launch at login",
            "Start the app when you sign in to this computer.",
            login,
            "label",
        );

        login.onchange = async () => {
            settingLogin = true;
            refresh();
            sayError();

            try {
                await api.action("window.login.set", { enabled: login.checked });
                saved();
            } catch (error) {
                sayError(error.message);
            } finally {
                settingLogin = false;
                refresh();
            }
        };

        const shortcutButton = action("", () => {
            recording = !recording;
            refresh();
        });

        shortcutButton.classList.add("key-record");

        shortcutButton.onblur = () => {
            recording = false;
            refresh();
        };

        shortcutButton.onkeydown = (event) => {
            if (!recording || event.key === "Tab") {
                return;
            }

            event.preventDefault();
            event.stopPropagation();

            if (event.key === "Escape") {
                recording = false;
                refresh();

                return;
            }

            const key = recordedShortcutKey(event);

            if (!key || event.repeat || !(event.ctrlKey || event.altKey || event.metaKey)) {
                return;
            }

            recording = false;
            refresh();
            void patch(
                "window",
                "shortcut",
                [
                    event.ctrlKey && "Ctrl",
                    event.altKey && "Alt",
                    event.metaKey && "Meta",
                    event.shiftKey && "Shift",
                    key,
                ]
                    .filter(Boolean)
                    .join("+"),
            );
        };

        const defaultKey = mac ? "Meta+Shift+P" : "Ctrl+Shift+P";
        const shortcutButtons = element("span", "", { className: "buttons" });

        shortcutButtons.append(
            shortcutButton,
            action("Use default", () => patch("window", "shortcut", defaultKey), "ghost"),
        );

        const shortcutRow = row("Shortcut", "", shortcutButtons);

        shortcutRow.row.classList.add("stack");
        const enabled = switchRow(
            "Global show/hide shortcut",
            "Show or hide Pi Pocket from any app.",
            "window",
            "shortcutEnabled",
        );
        const startup = [
            group("Startup and tray"),
            switchRow(
                "Close to tray",
                mac
                    ? "Keep the app running in the menu bar after you close the window."
                    : "Keep the app running in the tray after you close the window.",
                "window",
                "closeToTray",
            ).row,
            launch.row,
            switchRow(
                "Start hidden at login",
                "Open in the tray instead of showing the window. Login changes apply the next time you sign in.",
                "window",
                "startHidden",
            ).row,
            group("Window and links"),
            selectRow(
                "Title bar",
                "Seamless draws the title bar in Pi Pocket’s colors. System uses the standard one.",
                "window",
                "titleBar",
                [
                    ["seamless", "Seamless"],
                    ["system", "System"],
                ],
            ).row,
        ];

        if (!mac) {
            startup.push(
                switchRow(
                    "Show menu bar",
                    "Show File, Edit, View and Help above the page. Alt shows it when hidden.",
                    "window",
                    "showMenuBar",
                ).row,
            );
        }

        const settings = cardOf(
            ...startup,
            selectRow(
                "Links to Pi Pocket pages",
                "Where links to this server open.",
                "window",
                "links",
                [
                    ["app", "App window"],
                    ["browser", "System browser"],
                ],
            ).row,
            group("Keyboard shortcut"),
            enabled.row,
            shortcutRow.row,
            advanced(
                switchRow(
                    "Enable developer tools",
                    "Inspect the page with the browser’s developer tools.",
                    "window",
                    "developerTools",
                ).row,
            ),
        );

        content.append(head("Window", "How the app opens, closes, and handles links."), settings);

        refresh = () => {
            refreshControls(settings, "window");

            if (!settingLogin) {
                login.checked = state.window.loginEnabled === true;
            }

            login.disabled = settingLogin || state.window.loginEnabled === null;
            launch.small.textContent =
                state.window.loginEnabled === null
                    ? "This system does not report login items for Pi Pocket."
                    : "Start the app when you sign in to this computer.";
            shortcutButton.textContent = recording
                ? "Press a shortcut…"
                : `Change shortcut (${describeShortcut(state.preferences.window.shortcut)})`;
            shortcutButton.setAttribute("aria-pressed", String(recording));
            shortcutRow.small.textContent = recording
                ? "Use a letter or number with Ctrl, Alt or the system key. Esc cancels."
                : state.preferences.window.shortcutEnabled && state.window.shortcutActive === false
                  ? "This shortcut is not active. It may be in use by another app. Choose another shortcut."
                  : `Now ${describeShortcut(state.preferences.window.shortcut)}.`;
            shortcutRow.small.hidden = false;
            shortcutRow.small.classList.toggle(
                "error",
                !recording &&
                    state.preferences.window.shortcutEnabled &&
                    state.window.shortcutActive === false,
            );
            shortcutRow.row.classList.toggle("off", !state.preferences.window.shortcutEnabled);
        };
    }

    // ——— Appearance ———

    function appearanceOptions() {
        const windows = state.platform === "windows";
        const transparent = switchRow(
            "See-through background",
            "Show the desktop behind Pi Pocket, with blur.",
            "appearance",
            "transparent",
        );
        const opacity = element("input", "", {
            type: "range",
            min: 0,
            max: 100,
            step: 1,
            value: state.preferences.appearance.opacity,
        });
        const exact = numberInput("Opacity (%)", "appearance", "opacity", 0, 100);
        const range = element("span", "", { className: "range" });
        const opacityRow = row(
            "Opacity",
            "Lower values show more of the desktop. Menus and cards stay solid.",
            range,
            "label",
        );
        const material = selectRow(
            "Blur",
            windows
                ? "Acrylic blurs what is behind the window. Mica tints it with your wallpaper."
                : "The macOS material behind the page.",
            "appearance",
            "material",
            windows
                ? [
                      ["acrylic", "Acrylic"],
                      ["mica", "Mica"],
                  ]
                : [
                      ["window", "Window"],
                      ["sidebar", "Sidebar"],
                      ["dark", "Dark glass"],
                      ["full-screen", "Full-screen"],
                  ],
        );

        opacity.setAttribute("aria-label", "Opacity slider");

        opacity.oninput = () => {
            exact.value = opacity.value;
        };

        opacity.onchange = () => patch("appearance", "opacity", Number(opacity.value));

        exact.oninput = () => {
            opacity.value = exact.value;
        };

        range.append(opacity, exact, element("span", "%", { className: "caption" }));

        const rows = [
            transparent.row,
            opacityRow.row,
            material.row,
            note(
                "Desktop Settings use this server’s light or dark theme, and remember it while the server is offline.",
            ),
        ];

        if (windows) {
            rows.push(
                selectRow(
                    "Tray menu style",
                    "Windows uses the standard menu. Pi Pocket draws it in the app’s colors.",
                    "appearance",
                    "trayStyle",
                    [
                        ["system", "Windows"],
                        ["pocket", "Pi Pocket"],
                    ],
                ).row,
            );
        }

        const settings = cardOf(...rows);

        content.append(
            head(
                "Appearance",
                "Colors follow your Pi Pocket theme. Adjust the background and system effects here.",
            ),
            settings,
        );

        refresh = () => {
            refreshControls(settings, "appearance");
            const on = state.preferences.appearance.transparent;
            const text = {
                "basic-blur":
                    "This version of Windows has no Acrylic or Mica, so See-through uses the Windows 10 blur. Blur has no effect.",
                unsupported: windows
                    ? "See-through is unavailable: Windows is not composing windows with transparency."
                    : "See-through is unavailable on this Mac.",
                "effects-off":
                    "See-through is off because Transparency effects is off in Windows Settings › Personalization › Colors.",
                "high-contrast": "See-through is off while a contrast theme is on in Windows.",
                "remote-desktop":
                    "See-through is off in a Remote Desktop session: Windows draws remote windows without transparency.",
                "increase-contrast":
                    "See-through is off while Increase contrast is on in System Settings › Accessibility › Display.",
                "reduce-transparency":
                    "See-through is off while Reduce transparency is on in System Settings › Accessibility › Display.",
                page: "The open page is not a Pi Pocket page, so it stays solid. Desktop Settings and Pi Pocket pages are see-through.",
                "full-screen": "See-through pauses in full screen.",
                "web-view":
                    "This version of macOS cannot make the Pi Pocket page see-through. The page uses a solid background.",
            }[state.window.effect];

            if (opacity !== document.activeElement && exact !== document.activeElement) {
                opacity.value = state.preferences.appearance.opacity;
            }

            // A reason that only matters while See-through is on stays quiet while it is off.
            const quiet = !on && ["page", "full-screen", "web-view"].includes(state.window.effect);

            transparent.small.textContent =
                (quiet ? null : text) ?? "Show the desktop behind Pi Pocket, with blur.";
            // Only a system that cannot show see-through is a warning; the rest explain scope.
            transparent.small.classList.toggle(
                "warn",
                !quiet &&
                    !["page", "full-screen", "basic-blur", "available"].includes(
                        state.window.effect,
                    ),
            );
            opacityRow.row.classList.toggle("off", !on);
            material.row.classList.toggle("off", !on);
        };
    }

    // ——— Dictation ———

    function dictationKeys() {
        const mac = state.platform === "macos";
        const modifiers = [
            "ControlLeft",
            "ControlRight",
            "AltLeft",
            "AltRight",
            "MetaLeft",
            "MetaRight",
            "ShiftLeft",
            "ShiftRight",
        ];
        const names = {
            Control: mac ? "Control" : "Ctrl",
            Alt: mac ? "Option" : "Alt",
            Meta: mac ? "Command" : "Windows",
            Shift: "Shift",
        };
        const defaultKey = mac ? "Right Option" : "Right Ctrl";

        const describe = (code) => {
            const mod = /^(Control|Alt|Meta|Shift)(Left|Right)$/.exec(code);

            if (code === "ContextMenu") {
                return "Menu (Apps)";
            }

            return mod ? `${mod[2]} ${names[mod[1]]}` : code.replace(/^(Key|Digit)/, "");
        };

        const keyRow = element("div", "", { className: "row stack" });
        const text = element("span", "", { className: "row-text" });
        const current = element("strong", "", { role: "status" });
        const prompt = element("small", "", { role: "status" });
        const buttons = element("span", "", { className: "buttons" });
        const learn = action("Learn key…", () => {
            if (recording) {
                stop();
            } else {
                learn.focus({ preventScroll: true });
                sayError();
                recording = new AbortController();
                window.addEventListener("blur", stop, { signal: recording.signal });
                tellHost(true);
                update();
            }
        });
        const reset = action("Default", () => save("default"), "ghost");
        const none = action("None", () => save("none"), "ghost");
        const behavior = selectRow(
            "Key behavior",
            "Hold to talk, or tap to start and tap again to stop.",
            "dictation",
            "keyMode",
            [
                ["both", "Hold or tap"],
                ["hold", "Hold"],
                ["tap", "Tap"],
            ],
        );
        const mode = behavior.control;
        let recording;
        let saving = false;
        let ordinary = null;
        const parts = new Set();

        learn.classList.add("key-record");
        text.append(current, prompt);
        buttons.append(learn, reset, none);
        keyRow.append(text, buttons);

        function update() {
            const { key, keyMode } = state.preferences.dictation;
            const label =
                {
                    default: `Default (${defaultKey})`,
                    none: "None",
                    "primary-shift-d": mac ? "Command + Shift + D" : "Ctrl + Shift + D",
                }[key] ??
                key?.split("+").map(describe).join(" + ") ??
                "None";
            const conflict = state.preferences.window.shortcutEnabled
                ? ` The Window shortcut (${describeShortcut(state.preferences.window.shortcut)}) is reserved.`
                : "";

            current.textContent = `Dictation key: ${label}`;
            const scope = state.preferences.dictation.anywhere
                ? "In Pi Pocket and other apps."
                : "In Pi Pocket only.";

            const choices = mac ? "a modifier" : "a modifier, the Menu (Apps) key";

            prompt.textContent = recording
                ? `Press a key or combination, then release it. Esc cancels.${conflict}`
                : `${scope} Use ${choices}, a function key, or a letter, number or Space with a modifier. System shortcuts cannot be used.`;
            learn.textContent = recording ? "Cancel learning" : "Learn key…";
            // A class, not aria-pressed: AX would make it a toggle button, not a button.
            learn.classList.toggle("recording", Boolean(recording));
            learn.disabled = reset.disabled = none.disabled = saving;
            mode.value = keyMode;
            mode.disabled = key === "none";
            behavior.row.classList.toggle("off", key === "none");
        }

        function tellHost(active) {
            if (webview) {
                send({ v: 1, type: "dictationRecorder", active });
            }
        }

        function stop() {
            if (recording) {
                recording.abort();
                recording = undefined;
                ordinary = null;
                parts.clear();
                tellHost(false);
                update();
            }
        }

        function reject(message) {
            stop();
            sayError(message);
        }

        async function save(key) {
            stop();
            saving = true;
            update();
            await patch("dictation", "key", key);
            saving = false;
            update();
        }

        function codeOf(event) {
            if (modifiers.includes(event.code) || /^(Space|F\d{1,2})$/.test(event.code)) {
                return event.code;
            }

            if (mac) {
                return /^(Key[A-Z]|Digit[0-9])$/.test(event.code) ? event.code : null;
            }

            // Only accept a side the WebView actually reports. Its virtual Ctrl/Alt codes
            // can represent either side; location can still distinguish an unrecognised code.
            const side = { 1: "Left", 2: "Right" }[event.location];
            const modifier = side && `${event.key}${side}`;

            if (modifiers.includes(modifier)) {
                return modifier;
            }

            // WebView2's virtual key follows the Windows layout; macOS uses the hardware position.
            const key = event.keyCode;

            if (event.code === "ContextMenu" || key === 0x5d) {
                return "ContextMenu";
            }

            return key >= 65 && key <= 90
                ? `Key${String.fromCharCode(key)}`
                : key >= 48 && key <= 57
                  ? `Digit${String.fromCharCode(key)}`
                  : null;
        }

        learn.onblur = stop;

        learn.onkeydown = (event) => {
            if (!recording || !event.isTrusted) {
                return;
            }

            if (event.key === "Tab") {
                stop();

                return;
            }

            if (!mac && (event.key === "AltGraph" || event.getModifierState("AltGraph"))) {
                reject("This keyboard layout uses AltGr to type. Choose a different key.");

                return;
            }

            if (event.isComposing || event.key === "Dead" || event.key === "Process") {
                reject("A key used for composing text cannot be the dictation key.");

                return;
            }

            event.preventDefault();
            event.stopPropagation();

            if (event.key === "Escape") {
                stop();

                return;
            }

            if (event.repeat) {
                return;
            }

            const code = codeOf(event);

            if (!code) {
                reject(
                    "This keyboard key cannot be used for dictation. Try a modifier or a function key.",
                );

                return;
            }

            if (ordinary) {
                reject("Use one key. Press and hold its modifiers first.");

                return;
            }

            parts.add(code);

            const held = (family) =>
                modifiers.some((mod) => mod.startsWith(family) && parts.has(mod));

            if (
                event.ctrlKey !== held("Control") ||
                event.altKey !== held("Alt") ||
                event.metaKey !== held("Meta") ||
                event.shiftKey !== held("Shift")
            ) {
                reject("Release all keys before you learn a combination.");

                return;
            }

            if (!modifiers.includes(code)) {
                ordinary = code;
            }
        };

        learn.onkeyup = (event) => {
            if (!recording || !event.isTrusted) {
                return;
            }

            event.preventDefault();
            event.stopPropagation();

            if (parts.has(codeOf(event))) {
                // macOS can omit the ordinary key-up if Command is held. Any member's release completes the chord.
                void save(
                    [
                        ...modifiers.filter((code) => parts.has(code)),
                        ...(ordinary ? [ordinary] : []),
                    ].join("+"),
                );
            }
        };

        leaveSection = stop;

        return { controls: [keyRow, behavior.row], update };
    }

    function recentDictations() {
        const list = element("ol", "", { className: "dictation-history" });
        const empty = note("No recent dictations.");
        const clear = action("Clear", () => run("dictation.clearRecent"), "secondary small");
        const footer = element("div", "", { className: "buttons dictation-history-actions" });
        const date = new Intl.DateTimeFormat(undefined, {
            dateStyle: "short",
            timeStyle: "medium",
        });
        let lastIds;

        clear.setAttribute("aria-label", "Clear recent dictations");
        footer.append(clear);
        const view = cardOf(
            note("The last five are kept only while the app runs."),
            empty,
            list,
            footer,
        );

        function update(entries) {
            const nextIds = entries.map(({ id }) => id).join(",");

            if (nextIds === lastIds) {
                return;
            }

            lastIds = nextIds;
            empty.hidden = entries.length > 0;
            list.hidden = footer.hidden = entries.length === 0;
            clear.disabled = entries.length === 0;
            list.replaceChildren(
                ...entries.map((entry, index) => {
                    const { id, at, source, status, preview } = entry;
                    const when = element("time", date.format(at), {
                        dateTime: new Date(at).toISOString(),
                    });
                    const origin = source === "anywhere" ? "Dictate anywhere" : "Pi Pocket";
                    const outcome =
                        status === "canceled"
                            ? " · Canceled"
                            : status === "error"
                              ? " · Error"
                              : "";
                    const copy = action("Copy", () => run("dictation.copyRecent", { id }));
                    const item = element("li", "", { className: "row dictation-entry" });
                    const text = element("span", "", { className: "row-text" });
                    const meta = element("small");

                    copy.setAttribute("aria-label", `Copy dictation ${index + 1}`);
                    meta.append(`${origin} · `, when, outcome);
                    text.append(meta, element("strong", preview));
                    item.append(text, copy);

                    return item;
                }),
            );
        }

        return { view, update };
    }

    function dictation() {
        const unavailable = state.dictation.status !== "available";
        const mac = state.platform === "macos";
        const keys = dictationKeys();
        const models = element("div", "", { className: "models" });
        const message = note("", "error");
        const progressRow = element("div", "", { className: "model-progress" });
        const progressText = element("small", "", { className: "caption", role: "status" });
        const bar = element("div", "", { className: "progress" });
        const fill = element("div");
        const cancel = action(
            "Cancel download",
            () => run("dictation.cancelDownload"),
            "ghost small",
        );
        const folder = row(
            "Model folder",
            "Downloaded speech models are kept here.",
            action("Show folder", () => run("dictation.showFolder")),
        );

        folder.row.querySelector("button").disabled = unavailable;
        bar.append(fill);
        progressRow.append(progressText, bar, cancel);

        const words = element("textarea", "", {
            rows: 3,
            maxLength: 2000,
            value: state.preferences.dictation.words ?? "",
            placeholder: "Names or terms, one per line",
        });

        words.setAttribute("aria-label", "Custom words (Parakeet models)");
        words.onchange = () => patch("dictation", "words", words.value);

        const permission = rowText("Permissions", "");
        const permissionRow = element("div", "", { className: "row" });
        const permissionButtons = element("span", "", { className: "buttons" });
        const ask = action("Ask again", () => run("dictation.anywhere.ask"));
        const system = action("Open System Settings", () =>
            run("dictation.anywhere.systemSettings"),
        );

        permission.small.setAttribute("role", "status");
        permissionButtons.append(...(mac ? [ask, system] : [system]));
        permissionRow.append(permission.text, permissionButtons);

        const anywhere = switchRow(
            "Enable Dictate anywhere",
            "Use the dictation key in any app, not only in Pi Pocket.",
            "dictation",
            "anywhere",
            unavailable,
        );
        const anywhereRows = [
            permissionRow,
            selectRow("Words go", "Where the words go when you stop.", "dictation", "destination", [
                ["paste", "Paste at cursor"],
                ["copy", "Copy only"],
            ]).row,
            switchRow(
                "Play start and stop tones",
                "A short sound when dictation starts and stops.",
                "dictation",
                "sound",
            ).row,
            note(
                "Dictation works offline in other apps. If the original text field is not safe to use, Pi Pocket can copy the words. If you copy something else during dictation, use Copy Last Dictation in the tray or π menu.",
            ),
        ];
        const recent = recentDictations();
        const modelBody = element("div", "", { className: "rows nested" });
        // Closed at first, as in the Electron app: the key and its options stay in view.
        const modelList = disclosure("Speech models", "", modelBody, {
            open: !state.dictation.selected,
        });
        const modelCount = modelList.toggle.querySelector(".card-description") ?? element("small");

        if (!modelCount.parentNode) {
            modelCount.className = "card-description";
            modelList.toggle.firstChild.append(modelCount);
        }

        modelBody.append(message, progressRow, models, folder.row);

        content.append(
            head("Dictation", "Turn speech into text without sending audio off this computer."),
            cardOf(
                note(
                    "Speech is recognized on this device. Enable Offline dictation in Pi Pocket’s Extensions menu and focus an editable composer. Dictation changes the draft; it never sends it.",
                ),
                modelList.wrapper,
            ),
            element("h3", "Dictation key", { className: "group-heading" }),
            cardOf(
                ...keys.controls,
                switchRow(
                    "Show words as you speak",
                    "Show the words in the draft while you talk.",
                    "dictation",
                    "live",
                    unavailable,
                ).row,
                stackRow(
                    "Custom words (Parakeet models)",
                    "Names and terms the model should prefer.",
                    words,
                ),
            ),
            element("h3", "Dictate anywhere", { className: "group-heading" }),
            cardOf(anywhere.row, ...anywhereRows),
            element("h3", "Recent dictations", { className: "group-heading" }),
            recent.view,
        );

        let modelKey;

        refresh = () => {
            keys.update();

            const speech = state.dictation;
            const task = speech.progress;
            const installed = speech.models?.filter((model) => model.installed).length ?? 0;
            const percent =
                task?.kind === "download" && task.total
                    ? Math.round((100 * task.written) / task.total)
                    : null;

            modelCount.textContent = unavailable
                ? "Unavailable"
                : `${installed} downloaded${speech.selected ? "" : " · none in use"}`;
            message.textContent = speech.message ?? "";
            message.hidden = !message.textContent;
            progressText.textContent =
                task?.kind === "download"
                    ? `Downloading and verifying${percent === null ? "…" : `… ${percent}%`}`
                    : task
                      ? "Updating speech models…"
                      : speech.busy
                        ? "Dictation is in progress…"
                        : "";
            progressRow.hidden = !progressText.textContent;
            bar.hidden = !task;
            bar.classList.toggle("indeterminate", Boolean(task) && percent === null);
            fill.style.width = percent === null ? "" : `${percent}%`;
            cancel.hidden = task?.kind !== "download";

            for (const item of anywhereRows) {
                item.hidden = !state.preferences.dictation.anywhere;
            }

            const access = speech.permissions;

            permission.small.textContent =
                access?.microphone === "blocked"
                    ? "Microphone access is off. Allow Pi Pocket to use the microphone in System Settings."
                    : access?.key === "permission"
                      ? "Allow Accessibility and Input Monitoring for the global key. Until then, use Dictate and Cancel Dictation from the π menu. Without Accessibility, Pi Pocket can only copy the words."
                      : access?.key === "unavailable"
                        ? "The global key is not available. Use Dictate from the tray or π menu."
                        : access?.microphone === "prompt"
                          ? "macOS may ask for microphone access when you first start dictation."
                          : "Use the dictation key or choose Dictate from the tray or π menu.";
            permission.small.hidden = false;
            ask.hidden = access?.key !== "permission";
            recent.update(
                speech.recent.filter(
                    ({ source }) => source !== "anywhere" || state.preferences.dictation.anywhere,
                ),
            );

            const next = JSON.stringify([speech.models, speech.selected, speech.busy]);

            if (next === modelKey) {
                return;
            }

            modelKey = next;
            models.replaceChildren(
                ...(speech.models ?? []).map((model) => {
                    const item = element("div", "", { className: "row model" });
                    const text = element("span", "", { className: "row-text" });
                    const name = element("strong", model.name);
                    const controls = element("span", "", { className: "buttons" });
                    const button = (label, kind, style) =>
                        action(label, () => run(`dictation.${kind}`, { model: model.id }), style);

                    if (model.recommended) {
                        name.append(element("span", "Recommended", { className: "tag" }));
                    }

                    if (model.id === speech.selected) {
                        name.append(element("span", "In use", { className: "tag in-use" }));
                    }

                    text.append(
                        name,
                        element(
                            "small",
                            `${model.languages} · ${Math.round(model.bytes / 1e6)} MB · ${model.license}`,
                        ),
                    );

                    if (model.limitation) {
                        text.append(element("small", model.limitation, { className: "warn" }));
                    }

                    if (model.installed) {
                        const use = button(
                            model.id === speech.selected ? "Selected" : "Select",
                            "select",
                        );
                        const remove = action(
                            "Remove",
                            async () => {
                                if (
                                    await confirm(
                                        `Remove ${model.name}?`,
                                        "It can be downloaded again.",
                                        "Remove",
                                        true,
                                    )
                                ) {
                                    await run("dictation.remove", { model: model.id });
                                }
                            },
                            "secondary danger",
                        );

                        use.disabled =
                            speech.busy ||
                            model.id === speech.selected ||
                            Boolean(model.limitation);
                        remove.disabled = speech.busy;
                        controls.append(use, remove);
                    } else if (!model.limitation) {
                        const download = button("Download", "download", "primary");

                        download.disabled = speech.busy;
                        controls.append(download);
                    }

                    item.append(text, controls);

                    return item;
                }),
            );

            if (!speech.models?.length) {
                models.replaceChildren(
                    note(unavailable ? "Speech models are not available." : "No speech models."),
                );
            }
        };
    }

    // ——— Notifications ———

    function notifications() {
        const permission = rowText("System permission", "");
        const permissionRow = element("div", "", { className: "row" });
        const status = pill();
        const system = action("Open system settings", () => run("notifications.systemSettings"));
        const controls = element("span", "", { className: "buttons" });
        const statusText = {
            prompt: [
                "Your computer may ask for permission the first time Pi Pocket shows a notification.",
                "Not asked yet",
                "checking",
            ],
            allowed: ["System settings allow Pi Pocket notifications.", "Allowed", "ok"],
            blocked: [
                "System settings block Pi Pocket notifications. The needs-you badge still shows.",
                "Blocked",
                "error",
            ],
            unknown: [
                "Check your system settings if notifications do not show.",
                "Unknown",
                "checking",
            ],
        };

        permission.small.setAttribute("role", "status");
        controls.append(status, system);
        permissionRow.append(permission.text, controls);

        content.append(
            head("Notifications", "Get alerts and answer approvals from your desktop."),
            cardOf(
                switchRow(
                    "Show notifications",
                    "Works while the app runs, including in the tray.",
                    "notifications",
                    "enabled",
                ).row,
                switchRow("Play a sound", "", "notifications", "sound").row,
                selectRow(
                    "Approve from notifications",
                    "Deny is available when you can answer a request from a notification. Always can show Allow even if part of the command is hidden.",
                    "notifications",
                    "approve",
                    [
                        ["full", "When the full command is shown"],
                        ["always", "Always"],
                        ["never", "Never"],
                    ],
                ).row,
                permissionRow,
                note("Choose which alerts the server sends in Pi Pocket → Menu → Notifications."),
                advanced(
                    numberRow(
                        "Command length limit (characters)",
                        "Control and other invisible characters show as codes, for example [U+000A]. Shortened commands are marked.",
                        "notifications",
                        "commandLimit",
                        20,
                        2000,
                    ).row,
                ),
            ),
        );

        refresh = () => {
            const [text, label, tone] =
                statusText[state.notifications.permission] ?? statusText.unknown;

            permission.small.textContent = text;
            permission.small.hidden = false;
            setPill(status, label, tone);
            system.hidden = state.notifications.permission === "allowed";
        };
    }

    const sections = {
        home,
        server,
        runner: runnerCard,
        updates,
        dictation,
        window: windowOptions,
        appearance: appearanceOptions,
        notifications,
    };

    function render() {
        leaveSection();

        leaveSection = () => {};

        refresh = () => {};

        content.replaceChildren();
        content.classList.remove("view");
        void content.offsetWidth; // Play the enter motion again for the new section.
        content.classList.add("view");
        sections[section]();
        refresh();
    }

    document
        .querySelectorAll("[data-section]")
        .forEach((button) => (button.onclick = () => showSection(button.dataset.section)));
    $("#back").onclick = goBack;
    $("#preferences").onclick = () => run("preferences.open");
    $("#diagnostics").onclick = () => run("logs.open");
    document.addEventListener("keydown", (event) => {
        // Esc goes back, as in the Electron app; not from a dialog or a key recorder. An open
        // list closes on Esc without sending the key to the page.
        if (event.key === "Escape" && !event.defaultPrevented && !$("dialog[open]")) {
            goBack();
        }
    });
    // Show the page even if the first state is slow, so the window is never blank.
    setTimeout(() => (document.documentElement.dataset.ready = ""), 3000);
    api.getState()
        .then(applyState)
        .catch((error) => sayError(error.message));
})();
