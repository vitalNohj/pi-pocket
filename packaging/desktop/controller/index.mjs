import { join } from "node:path";
import {
    HOST_COMMANDS,
    isId,
    isRecord,
    isSection,
    isText,
    menuModel,
    onlyKeys,
    packet,
    PAGE_RECOVERY,
    PIN_GLYPHS,
} from "../protocol/index.mjs";
import { choice, initialState, materials, preferenceRules } from "../protocol/state.mjs";
import {
    allowedOrigins,
    bridgeIdentity,
    connectionError,
    probeServer,
    serverAddress,
    signInOrigin,
} from "./connection/probe.mjs";
import { retryDelay } from "./connection/retry.mjs";
import { diagnostics, observeDiagnostics } from "./diagnostics/log.mjs";
import { dictationKeyMatchesWindow, dictationKeyProblem } from "./dictation/keys.mjs";
import {
    checkLocalFolders,
    checkLocalPort,
    localDefaults,
    localFolder,
    localRules,
    localSettings,
    sameLocalSettings,
} from "./local-server/settings.mjs";
import {
    patchPreferences,
    readPreferences,
    readWindowThemes,
    savePreferences,
    saveWindowThemes,
    WINDOW_PREFERENCES_VERSION,
    validWindowTheme,
    WINDOW_THEME_LIMIT,
    windowThemeKey,
} from "./preferences.mjs";
import {
    importWindowPreferences,
    loginSetting,
    migrateWindowPreferences,
    shortcutSetting,
    validWindowStatus,
} from "./window-preferences.mjs";

const localStates = ["stopped", "starting", "running", "error"];
const localRetrySeconds = [2, 4, 8, 16, 32];
const localStableMs = 60_000;
const localStartupProblems = {
    "startup-failed": "Pi Pocket did not get ready with these settings.",
    "port-in-use":
        "The port is in use. Choose a different port or connect to a known server from Another server.",
    "tailscale-disconnected":
        "Tailscale is not connected. Connect Tailscale, then start Pi Pocket again.",
    "cloudflared-missing":
        "Cloudflare Tunnel needs cloudflared. Install it, then start Pi Pocket again.",
};
const validLauncherExit = (data) =>
    onlyKeys(data, ["launch", "status", "signal", "problem"]) &&
    isId(data.launch) &&
    Number.isInteger(data.status) &&
    data.status >= -2147483648 &&
    data.status <= 2147483647 &&
    typeof data.signal === "boolean" &&
    (data.problem === undefined ||
        (typeof data.problem === "string" && Object.hasOwn(localStartupProblems, data.problem)));
const unavailable = () => connectionError("unavailable", "This action is not available yet.");
const invalid = () => connectionError("invalid", "Check the values and try again.");
const previewRequired = () =>
    connectionError("preview", "Confirm that you want to open this sign-in webpage.");
const noData = (data) => data === undefined;
const optionalSection = (data) =>
    data === undefined || (onlyKeys(data, ["section"]) && isSection(data.section));
const pinId = (id) =>
    typeof id === "string" && /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id));
const pinFeed = (value) =>
    typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

function validLocal(data) {
    return (
        onlyKeys(data, [
            "status",
            "owned",
            "verified",
            "address",
            "message",
            "launch",
            "settings",
        ]) &&
        (data.launch === undefined || (data.owned && isId(data.launch))) &&
        localStates.includes(data.status) &&
        typeof data.owned === "boolean" &&
        typeof data.verified === "boolean" &&
        (data.status !== "running"
            ? data.address === undefined
            : Boolean(signInOrigin(data.address))) &&
        (data.message === undefined || isText(data.message, 1024)) &&
        (data.settings === undefined ||
            (data.status === "running" && data.owned && localSettings(data.settings)))
    );
}

function cleanPin(item) {
    return isRecord(item) &&
        pinId(item.id) &&
        isText(item.title, 160) &&
        isText(item.label, 80) &&
        typeof item.state === "string" &&
        Object.hasOwn(PIN_GLYPHS, item.state) &&
        item.url === `/s/${item.id}`
        ? { id: item.id, title: item.title, label: item.label, state: item.state, url: item.url }
        : null;
}

export class DesktopController {
    #state;
    #file;
    #write;
    #log;
    #flushLog;
    #stopDiagnostics;
    #legacyWindowFile;
    #themeFile;
    #themes = new Map();
    #savingThemes = null;
    #changingLogin = false;
    #subscribed = false;
    #pending = new Map();
    #actions = new Map();
    #commands = new Map();
    #reports = new Map();
    #clearDictationHistory = () => {};
    #rules = structuredCloneRules();
    #saving = Promise.resolve();
    #id = 0;
    #generation = 0;
    #switched = null;
    #checks = null;
    #startup = null;
    #checkingPage = null;
    #timer = null;
    #failures = 0;
    #localOpening = false;
    #localStopping = false;
    #localSelection = null;
    #localLaunch = 0;
    #localLaunchSettings;
    #localExitId = 0;
    #localRecovery = null;
    #localReadyAt = null;
    #closed = false;

    constructor({ folder, platform, version, existingInstall, write }) {
        this.#state = initialState(platform, version, existingInstall);
        this.#state.preferences.server = localDefaults();
        Object.assign(this.#rules.server, localRules);
        this.#file = join(folder, "desktop.json");
        this.#legacyWindowFile = join(folder, "window.json");
        this.#themeFile = join(folder, "window-themes.json");
        this.#rules.appearance.material = choice(...materials[platform]);
        this.#write = write;
        const log = diagnostics(folder);

        this.#log = log.write;
        this.#flushLog = log.flush;
        this.#stopDiagnostics = observeDiagnostics(this, log.write);

        for (const action of HOST_COMMANDS) {
            this.registerHostCommand(action, noData);
        }

        this.registerHostCommand("settings.open", optionalSection);
        this.registerHostCommand(
            "window.pinned",
            (data) => onlyKeys(data, ["id", "feed"]) && pinId(data.id) && pinFeed(data.feed),
        );
        this.registerHostCommand("window.shortcut", shortcutSetting);
        this.registerHostCommand("window.login.set", loginSetting);
        this.registerHostCommand("window.login.prepare", noData);
        this.registerAction("window.login.set", loginSetting, (data) => this.#setLogin(data));

        for (const action of HOST_COMMANDS.filter(
            (action) => !action.startsWith("local.") || action === "local.log",
        )) {
            this.registerAction(action, this.#commands.get(action), (data) =>
                this.#windowAction(action, data),
            );
        }

        const address = (data) =>
            onlyKeys(data, ["address"]) && Boolean(serverAddress(data.address));

        this.registerAction("home.check", address, (data) =>
            this.#check(serverAddress(data.address)),
        );
        this.registerAction("home.connect", address, (data) =>
            this.#connect(serverAddress(data.address)),
        );
        this.registerAction("home.preview", address, (data) =>
            this.#connect(serverAddress(data.address), true),
        );
        this.registerAction("home.retry", noData, () => this.#retry());
        this.registerAction("home.local.open", noData, () => {
            const recovery = this.#localRecovery;

            return recovery && this.#state.home.local.status === "error"
                ? this.#startLocalNow(recovery.launch)
                : this.#localOpen();
        });
        this.registerAction("home.local.stop", noData, () => this.#localStop());
        this.registerAction("home.local.restart", noData, () => this.#localRestart());
        this.registerAction(
            "home.local.startNow",
            (data) => onlyKeys(data, ["launch"]) && isId(data.launch),
            (data) => this.#startLocalNow(data.launch),
        );
        this.registerHostReport("local.launcherExit", validLauncherExit, (data) =>
            this.#localExited(data),
        );
        this.registerAction("home.local.apply", noData, () => this.#localOpen({ replace: true }));
        this.registerHostCommand(
            "local.inspect",
            (data) => onlyKeys(data, ["data"]) && localFolder(data.data),
        );
        this.registerHostCommand(
            "local.open",
            (data) =>
                onlyKeys(data, ["settings", "replace"]) &&
                localSettings(data.settings) &&
                typeof data.replace === "boolean",
        );
        const folderKind = (data) =>
            onlyKeys(data, ["kind", "folder"]) && ["cwd", "data"].includes(data.kind);

        this.registerHostCommand(
            "local.pickFolder",
            (data) => folderKind(data) && localFolder(data.folder),
        );
        this.registerAction(
            "server.pickFolder",
            (data) => folderKind(data) && isText(data.folder, 2048),
            async ({ kind, folder: draft }) => {
                const folder = await this.callHost(
                    "local.pickFolder",
                    {
                        kind,
                        folder: localFolder(draft) ? draft : this.#state.preferences.server[kind],
                    },
                    360000,
                );

                if (folder !== null && !localFolder(folder)) {
                    throw connectionError("folder", "Choose an absolute folder on this computer.");
                }

                return folder;
            },
        );
    }

    async load() {
        const rules = {
            ...this.#rules,
            home: {
                ...this.#rules.home,
                mode: (mode) => [null, "local", "remote"].includes(mode),
                remoteAddress: (address) => address === "" || serverAddress(address) !== null,
            },
        };
        const saved = await readPreferences(this.#file, this.#state.preferences, rules);
        const prefs = saved.preferences.home;

        prefs.remoteAddress = serverAddress(prefs.remoteAddress) || "";
        prefs.allowedOrigins = this.#origins(prefs.allowedOrigins);

        if (prefs.mode === "remote" && !prefs.remoteAddress) {
            prefs.mode = null;
            saved.warnings.push("The saved server address is invalid. Choose a server on Home.");
        }

        const upgrade = saved.windowPreferencesVersion < WINDOW_PREFERENCES_VERSION;

        // Version 1 imported the old Window Options file already: read it again only to learn whether
        // the person chose a title bar there, without importing its fields a second time.
        const chosenTitleBar =
            upgrade &&
            (await importWindowPreferences(this.#legacyWindowFile, saved.preferences, this.#rules, {
                apply: saved.windowPreferencesVersion < 1,
            }));

        if (upgrade) {
            // Before version 2, an upgraded install defaulted to the System title bar, and version 1
            // stored that default like a choice. Move those installs to Seamless once. A title bar chosen
            // in the old Window Options menu means the default never applied, so a System title bar
            // then is that choice or a later one in Desktop Settings, and it is kept.
            migrateWindowPreferences(saved.preferences, chosenTitleBar);
        }

        if (
            dictationKeyMatchesWindow(
                saved.preferences.dictation.key,
                this.#state.platform,
                saved.preferences.window,
            )
        ) {
            // A hand edit cannot bind both actions. Keep the Window shortcut and warn in Settings.
            saved.preferences.dictation.key = "none";
            saved.warnings.push("The dictation key is off because it matches the Window shortcut.");
        }

        this.#state.preferences = saved.preferences;
        this.#state.warnings = saved.warnings;
        this.#themes = await readWindowThemes(this.#themeFile);

        if (prefs.mode === "remote") {
            this.#state.window.theme = this.#themeFor("remote", prefs.remoteAddress);
        } else if (prefs.mode === "local") {
            // The native host does not know the local address yet. Before it opens, use the
            // last local palette, never the palette of the last remote connection.
            this.#state.window.theme =
                [...this.#themes].findLast(([key]) => key.startsWith("local:"))?.[1] ?? null;
        }

        if (upgrade && !saved.warnings.length) {
            await savePreferences(this.#file, this.#state.preferences).catch(() => {
                this.#state.warnings.push("Desktop settings could not be saved.");
            });
        }

        this.#log("controller.start");
    }

    async begin() {
        const { mode, remoteAddress, connectAtStartup } = this.#state.preferences.home;

        try {
            if (mode === "local") {
                await this.#localOpen();
            } else {
                const initial = this.#state.home.local;

                void this.callHost("local.inspect", { data: this.#state.preferences.server.data })
                    .then((local) => {
                        if (this.#state.home.local === initial && !this.#closed) {
                            this.#local(local);
                        }
                    })
                    .catch(() => {});

                if (mode === "remote" && connectAtStartup) {
                    this.#startup = { address: remoteAddress, failures: 0 };
                    await this.#trySavedRemote("initial");
                }
            }
        } catch (error) {
            this.#log("home.start", error.code || "error");
        }
    }

    registerAction(name, validate, run) {
        this.#actions.set(name, { validate, run });
    }

    registerHostCommand(name, validate) {
        this.#commands.set(name, validate);
    }

    registerHostReport(name, validate, run) {
        this.#reports.set(name, { validate, run });
    }

    registerDictationHistoryReset(reset) {
        this.#clearDictationHistory = () => {
            reset();
            this.#state.dictation.recent = [];
        };
    }

    get activeGeneration() {
        return this.#state.home.active?.generation ?? 0;
    }

    get dictationPreferences() {
        return { ...this.#state.preferences.dictation };
    }

    registerPreference(section, key, defaultValue, validate) {
        if (!isSection(section) || !validate(defaultValue)) {
            throw new Error("Invalid desktop preference definition");
        }

        this.#rules[section][key] = validate;
        this.#state.preferences[section][key] = defaultValue;
    }

    setSlice(section, delta) {
        if (
            !["runner", "updates", "dictation", "notifications", "window"].includes(section) ||
            !isRecord(delta)
        ) {
            throw new Error("Invalid desktop state slice");
        }

        Object.assign(this.#state[section], delta);
        this.#publish();
    }

    snapshot() {
        return structuredClone({ ...this.#state, menus: menuModel(this.#state) });
    }

    #publish() {
        this.#state.revision++;

        if (this.#subscribed) {
            this.#write(packet("state", { state: this.snapshot() }));
        }
    }

    callHost(action, data, wait = 15000) {
        if (this.#closed || this.#pending.size >= 24 || !this.#commands.get(action)?.(data)) {
            return Promise.reject(unavailable());
        }

        this.#id = (this.#id % 2147483647) + 1;
        const id = this.#id;

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#pending.delete(id);
                reject(
                    connectionError(
                        "host-timeout",
                        "The app did not complete this action in time.",
                    ),
                );
            }, wait).unref();

            this.#pending.set(id, { timer, resolve, reject });
            this.#write(packet("host", { id, action, ...(data === undefined ? {} : { data }) }));
        });
    }

    async receive({ id, command, value }) {
        try {
            let result;

            switch (command) {
                case "subscribe":
                case "getState":
                    if (value !== undefined) {
                        throw invalid();
                    }

                    if (command === "subscribe") {
                        this.#subscribed = true;
                    }

                    result = this.snapshot();
                    break;

                case "action": {
                    if (!onlyKeys(value, ["id", "data"])) {
                        throw invalid();
                    }

                    const action = this.#actions.get(value.id);

                    if (!action) {
                        throw unavailable();
                    }

                    if (!action.validate(value.data)) {
                        throw invalid();
                    }

                    result = await action.run(value.data);
                    break;
                }

                case "patchPreferences":
                    await this.#patch(value);
                    result = this.snapshot();
                    break;

                case "host.report": {
                    if (!onlyKeys(value, ["event", "data"])) {
                        throw invalid();
                    }

                    const report = this.#reports.get(value.event);

                    if (report) {
                        if (!report.validate(value.data)) {
                            throw invalid();
                        }

                        result = await report.run(value.data);
                    } else if (!(await this.#report(value.event, value.data))) {
                        throw invalid();
                    }

                    break;
                }

                case "host.result":
                    this.#hostResult(value);
                    break;
            }

            this.#write(packet("result", { id, ok: true, value: result ?? null }));
        } catch (error) {
            const safe =
                isRecord(error) && isText(error.code, 40) && isText(error.message, 1024)
                    ? error
                    : unavailable();

            this.#write(packet("result", { id, ok: false, error: safe }));
        }
    }

    #hostResult(data) {
        if (
            !onlyKeys(data, ["id", "ok", "value", "error"]) ||
            !isId(data.id) ||
            typeof data.ok !== "boolean"
        ) {
            throw invalid();
        }

        const pending = this.#pending.get(data.id);

        if (!pending) {
            return;
        }

        this.#pending.delete(data.id);
        clearTimeout(pending.timer);

        if (data.ok) {
            pending.resolve(data.value);
        } else if (
            onlyKeys(data.error, ["code", "message"]) &&
            isText(data.error.code, 40) &&
            isText(data.error.message, 1024)
        ) {
            pending.reject(connectionError(data.error.code, data.error.message));
        } else {
            pending.reject(unavailable());
        }
    }

    async #windowAction(action, data) {
        const active = this.#state.home.active;

        if (
            ["window.newSession", "window.newWindow", "window.reload"].includes(action) &&
            !active
        ) {
            throw connectionError("no-page", "Open a Pi Pocket server first.");
        }

        if (
            action === "window.pinned" &&
            (this.#state.page.pinFeed !== data.feed ||
                !this.#state.page.pins.some((pin) => pin.id === data.id))
        ) {
            throw unavailable();
        }

        return this.callHost(action, data);
    }

    async #report(event, data) {
        const page = this.#state.page;
        const window = this.#state.window;

        if (event === "local") {
            const accepted = this.#local(data);

            if (accepted && data.status === "error") {
                this.#log("local.exit", "unexpected");
            }

            return accepted;
        }

        if (event === "visibility" && typeof data === "boolean") {
            page.visible = data;
        } else if (event === "focus" && typeof data === "boolean") {
            window.focused = data;
        } else if (
            event === "power" &&
            onlyKeys(data, ["idle", "suspended"]) &&
            typeof data.idle === "boolean" &&
            typeof data.suspended === "boolean"
        ) {
            window.idle = data.idle;
            window.suspended = data.suspended;
        } else if (
            event === "platform" &&
            onlyKeys(data, ["loginEnabled"]) &&
            typeof data.loginEnabled === "boolean"
        ) {
            if (window.loginEnabled === data.loginEnabled) {
                return true;
            }

            window.loginEnabled = data.loginEnabled;
        } else if (
            event === "notifications" &&
            onlyKeys(data, ["decision"]) &&
            typeof data.decision === "string" &&
            /^(?:suppressed|(?:silent|sound)\.(?:allow-deny|deny|no-actions))$/.test(data.decision)
        ) {
            this.#log("notifications.approval", data.decision);

            return true;
        } else if (
            event === "notifications" &&
            onlyKeys(data, ["permission"]) &&
            ["unknown", "prompt", "allowed", "blocked"].includes(data.permission)
        ) {
            this.#state.notifications.permission = data.permission;
        } else if (event === "window.status" && validWindowStatus(data)) {
            if (Object.entries(data).every(([key, value]) => window[key] === value)) {
                return true;
            }

            Object.assign(window, data);
        } else if (
            event === "window.theme" &&
            onlyKeys(data, ["generation", "palette"]) &&
            this.#state.home.active?.kind === "pocket" &&
            this.#state.home.active.generation === data.generation &&
            validWindowTheme(data.palette)
        ) {
            const { address, mode } = this.#state.home.active;

            await this.#rememberTheme(mode, address, data.palette);

            return true;
        } else if (event === "page.previewIdentity") {
            return this.#promotePreview(data);
        } else if (isRecord(data) && this.#state.home.active?.generation === data.generation) {
            if (
                event === "page" &&
                onlyKeys(data, ["generation", "committedOrigin", "hung", "recovery"]) &&
                (data.committedOrigin === null || signInOrigin(data.committedOrigin)) &&
                (data.hung === undefined || typeof data.hung === "boolean") &&
                (data.recovery === undefined || PAGE_RECOVERY.includes(data.recovery))
            ) {
                const hung =
                    data.recovery === undefined ? (data.hung ?? false) : data.recovery === "hung";
                const recovery = data.recovery ?? "none";

                if (
                    page.recovery === recovery &&
                    page.committedOrigin === data.committedOrigin &&
                    page.hung === hung
                ) {
                    return true;
                }

                Object.assign(page, { committedOrigin: data.committedOrigin, hung, recovery });
            } else if (
                event === "pins" &&
                onlyKeys(data, ["generation", "feed", "items"]) &&
                Array.isArray(data.items) &&
                data.items.length <= 20 &&
                (pinFeed(data.feed) || (data.feed === null && data.items.length === 0))
            ) {
                // Only the native bridge knows which document/account owns the feed. A main-window
                // navigation or a change in focus does not invalidate another document’s pins.
                page.pinFeed = data.feed;
                page.pins = data.items.map(cleanPin).filter(Boolean);
            } else if (
                event === "badge" &&
                Number.isInteger(data.count) &&
                data.count >= 0 &&
                data.count <= 2147483647
            ) {
                page.badge = data.count;
            } else {
                return false;
            }
        } else {
            return false;
        }

        this.#publish();

        return true;
    }

    #themeFor(mode, address) {
        return this.#themes.get(windowThemeKey(mode, serverAddress(address))) ?? null;
    }

    async #rememberTheme(mode, address, palette) {
        const key = windowThemeKey(mode, serverAddress(address));
        // A palette can leave out a control color, so compare the fields of both.
        const same = (previous) =>
            previous &&
            Object.keys(palette).length === Object.keys(previous).length &&
            Object.keys(palette).every((field) => palette[field] === previous[field]);

        if (!same(this.#themes.get(key)) || [...this.#themes.keys()].at(-1) !== key) {
            const next = new Map(this.#themes);

            next.delete(key);

            if (next.size >= WINDOW_THEME_LIMIT) {
                next.delete(next.keys().next().value);
            }

            next.set(key, palette);
            this.#themes = next;
            this.#savingThemes ??= this.#writeThemes();
        }

        if (!same(this.#state.window.theme)) {
            this.#state.window.theme = palette;
            this.#publish();
        }

        await this.#savingThemes;
    }

    async #writeThemes() {
        // The cache is best-effort. Coalesce bursts and do not touch the user's preferences file.
        let writing;

        do {
            writing = this.#themes;
            await saveWindowThemes(this.#themeFile, writing).catch(() =>
                this.#log("window.theme.save"),
            );
        } while (!this.#closed && writing !== this.#themes);

        this.#savingThemes = null;
    }

    #local(data) {
        if (!validLocal(data)) {
            return false;
        }

        this.#state.home.local = data;
        this.#publish();

        return true;
    }

    #origins(origins) {
        return [...new Set(origins.map(signInOrigin))];
    }

    #save(transform, prepare) {
        const result = this.#saving.then(async () => {
            const previous = this.#state.preferences;
            const next = transform(previous);

            if (!next) {
                throw invalid();
            }

            const rollback = await prepare?.(previous, next);

            try {
                await savePreferences(this.#file, next);
            } catch (error) {
                this.#log("preferences.save", "error");
                await rollback?.().catch(() => {});

                throw connectionError("save", "Desktop settings could not be saved.");
            }

            this.#state.preferences = next;
            this.#state.warnings = [];
            this.#publish();
        });

        this.#saving = result.catch(() => {});

        return result;
    }

    async #patch(patch) {
        await this.#save(
            (previous) => {
                const { platform } = this.#state;
                const learningKey =
                    isRecord(patch?.dictation) && Object.hasOwn(patch.dictation, "key");
                const problem = learningKey && dictationKeyProblem(patch.dictation.key, platform);

                if (problem) {
                    throw connectionError("dictation-key", problem);
                }

                const next = patchPreferences(previous, patch, this.#rules);

                if (next && dictationKeyMatchesWindow(next.dictation.key, platform, next.window)) {
                    throw connectionError(
                        "dictation-key-conflict",
                        learningKey
                            ? "This combination is the Window shortcut. Choose a different dictation key."
                            : "This combination is the dictation key. Choose a different Window shortcut.",
                    );
                }

                if (next) {
                    next.home.allowedOrigins = this.#origins(next.home.allowedOrigins);
                }

                return next;
            },
            async (previous, next) => {
                if (patch.server) {
                    await checkLocalFolders(next.server);
                }

                if (!patch.window) {
                    return;
                }

                const old = previous.window;
                const wanted = next.window;

                if (old.startHidden && !wanted.startHidden) {
                    await this.callHost("window.login.prepare");
                }

                if (
                    wanted.shortcutEnabled !== old.shortcutEnabled ||
                    (wanted.shortcutEnabled && wanted.shortcut !== old.shortcut)
                ) {
                    // The OS must accept the candidate before it replaces the saved binding.
                    await this.callHost("window.shortcut", {
                        enabled: wanted.shortcutEnabled,
                        shortcut: wanted.shortcut,
                    });

                    return () =>
                        this.callHost("window.shortcut", {
                            enabled: old.shortcutEnabled,
                            shortcut: old.shortcut,
                        });
                }
            },
        );

        if (Object.hasOwn(patch, "home")) {
            this.#scheduleStartup();
            this.#monitor();
        }
    }

    async #setLogin(data) {
        if (this.#changingLogin) {
            throw connectionError("busy", "Wait for the current login change to finish.");
        }

        this.#changingLogin = true;

        try {
            const enabled = await this.callHost("window.login.set", data);

            if (!this.#report("platform", { loginEnabled: enabled }) || enabled !== data.enabled) {
                throw connectionError("login", "The system did not change Launch at login.");
            }
        } finally {
            this.#changingLogin = false;
        }
    }

    async #check(address) {
        this.#checks?.abort();
        const check = new AbortController();

        this.#checks = check;

        try {
            return await this.#probe(address, check);
        } finally {
            if (this.#checks === check) {
                this.#checks = null;
            }
        }
    }

    async #probe(address, attempt, background = false) {
        const checking = { address, status: "checking", message: "Checking the server…" };
        const previous = this.#state.home.check;

        if (!background) {
            this.#state.home.check = checking;
            this.#publish();
        }

        const report = (data) => {
            const current = this.#state.home.check;

            // Leave the last result visible during startup retries, including Retry now and
            // the preview control. Do not overwrite a newer Check or a different address.
            const ownsCheck = background
                ? current === previous &&
                  previous?.address === address &&
                  previous.status !== "checking"
                : current === checking;

            if (!attempt.signal.aborted && ownsCheck) {
                this.#state.home.check = { address, ...data };
                this.#publish();
            }
        };

        try {
            const match = await probeServer(address, this.#state.preferences.home, attempt.signal);

            report({ status: match.kind, message: match.message });

            return match;
        } catch (error) {
            if (!attempt.signal.aborted) {
                report({ status: "error", message: error.message, code: error.code });
                this.#log("home.probe", error.code);
            } else if (!this.#closed && this.#state.home.check === checking) {
                this.#state.home.check = null;
                this.#publish();
            }

            throw error;
        }
    }

    #switchAttempt() {
        this.#cancelStartup();
        this.#switched?.abort();
        this.#checks?.abort();
        this.#switched = new AbortController();

        return this.#switched;
    }

    async #connect(address, preview = false) {
        const check = this.#state.home.check;

        if (preview && (check?.address !== address || check?.status !== "preview")) {
            throw invalid();
        }

        const attempt = this.#switchAttempt();
        const match = await this.#probe(address, attempt);

        if (match.kind === "preview" && !preview) {
            throw previewRequired();
        }

        return this.#activate(attempt, "remote", address, match);
    }

    async #activate(attempt, mode, address, match, stale = () => false) {
        const checkCanceled = () => {
            if (attempt.signal.aborted || this.#closed || stale()) {
                throw connectionError("canceled", "A different connection was selected.");
            }
        };

        await this.#save((previous) => {
            checkCanceled();

            return {
                ...previous,
                home: {
                    ...previous.home,
                    mode,
                    remoteAddress: mode === "remote" ? address : previous.home.remoteAddress,
                },
            };
        });
        checkCanceled();

        return this.#openConnection(mode, address, match);
    }

    #promotePreview(data) {
        const { active, check } = this.#state.home;
        const match = bridgeIdentity(data?.bridge);

        // Only the native host can report this result. Its isolated check is bound to one main
        // document; the generation here also fences late reports during a connection switch.
        if (
            this.#closed ||
            active?.mode !== "remote" ||
            active.kind !== "preview" ||
            !onlyKeys(data, ["generation", "origin", "bridge"]) ||
            data.generation !== active.generation ||
            data.origin !== new URL(active.address).origin ||
            !match
        ) {
            return false;
        }

        if (check?.address === active.address && check.status === "preview") {
            this.#state.home.check = {
                address: active.address,
                status: match.kind,
                message: match.message,
            };
        }

        this.#openConnection("remote", active.address, match, active.allowedOrigins);

        return true;
    }

    #openConnection(mode, address, { kind, bridge }, verifiedOrigins) {
        this.#clearDictationHistory();
        this.#failures = 0;
        this.#state.home.active = {
            mode,
            address,
            kind,
            bridge,
            status: "connected",
            generation: ++this.#generation,
            allowedOrigins:
                mode === "remote"
                    ? [...(verifiedOrigins ?? this.#state.preferences.home.allowedOrigins)]
                    : [],
            ...(verifiedOrigins ? { verifiedInView: true } : {}),
        };
        this.#state.window.theme = kind === "pocket" ? this.#themeFor(mode, address) : null;
        Object.assign(this.#state.page, {
            generation: this.#generation,
            committedOrigin: null,
            pins: [],
            pinFeed: null,
            badge: 0,
            hung: false,
            recovery: "none",
        });
        this.#publish();
        this.#monitor();

        return this.#state.home.active;
    }

    #clearLocalRecovery() {
        clearTimeout(this.#localRecovery?.timer);
        this.#localRecovery = null;
    }

    #retireLocalPage() {
        if (this.#state.home.active?.mode !== "local") {
            return;
        }

        this.#state.home.active = null;
        this.#clearDictationHistory();
        // Keep the remembered local theme visible in offline Settings.
        Object.assign(this.#state.page, {
            pins: [],
            pinFeed: null,
            badge: 0,
            committedOrigin: null,
            hung: false,
            recovery: "none",
        });
        this.#monitor();
    }

    #localExited({ launch, status, signal, problem }) {
        if (
            this.#closed ||
            this.#localStopping ||
            launch < this.#localLaunch ||
            launch <= this.#localExitId
        ) {
            return false;
        }

        const wasReady = launch === this.#localLaunch && this.#localReadyAt !== null;

        this.#log("local.exit", "unexpected");

        if (!wasReady && this.#localOpening && this.#state.home.local.status === "starting") {
            // This exit makes the pending open result stale, so it must record the failed start.
            this.#log("local.start", "failed");
        }

        if (wasReady && performance.now() - this.#localReadyAt >= localStableMs) {
            this.#clearLocalRecovery();
        }

        this.#localReadyAt = null;
        this.#localExitId = launch;
        this.#retireLocalPage();

        // Keep the budget across quick crashes, even if each attempt reached readiness.
        // The notice keeps the first launch ID, so Start now works during a later delay.
        const warn = !this.#localRecovery;
        const recovery = (this.#localRecovery ??= {
            launch,
            attempts: 0,
            settings: wasReady ? this.#localLaunchSettings : undefined,
        });

        clearTimeout(recovery.timer);
        recovery.timer = null;

        // Do not retry a known configuration error. A generic exit code 1 can also
        // mean a forced Windows exit, so it still uses the normal retry budget.
        const fatal =
            (!signal && status === 78) || (problem !== undefined && problem !== "startup-failed");
        const delay = fatal ? 0 : (localRetrySeconds[recovery.attempts] ?? 0);
        const reason = signal ? `signal ${status}` : `exit code ${status}`;
        // Keep actionable setup guidance, but do not label a retryable crash a settings error.
        const guidance = fatal && problem ? `${localStartupProblems[problem]} ` : "";
        const next = fatal
            ? "Fix the startup problem before trying again."
            : delay
              ? `Pi Pocket will try to start it again in ${delay} seconds.`
              : `Automatic retries stopped after ${localRetrySeconds.length} attempts.`;

        recovery.delay = delay;
        this.#local({
            status: "error",
            owned: false,
            verified: false,
            message: `${guidance}The local launcher stopped unexpectedly (${reason}). ${next} Select Show server log for details.`,
        });
        this.#scheduleLocalRetry();

        return warn;
    }

    #scheduleLocalRetry() {
        const recovery = this.#localRecovery;

        if (this.#closed || this.#localOpening || !recovery?.delay || recovery.timer) {
            return;
        }

        recovery.timer = setTimeout(() => {
            if (this.#localRecovery === recovery) {
                recovery.attempts++;
                void this.#localOpen({ recovery, retry: true }).catch(() => {});
            }
        }, recovery.delay * 1000).unref();
    }

    #startLocalNow(launch) {
        const recovery = this.#localRecovery;

        if (
            recovery?.launch !== launch ||
            this.#state.home.local.status !== "error" ||
            this.#localOpening ||
            this.#localStopping
        ) {
            return;
        }

        this.#clearLocalRecovery();

        // A manual retry is a new recovery episode, but it must not switch away from remote.
        return this.#localOpen({ recovery });
    }

    async #localOpen({ recovery = null, replace = false, retry = false } = {}) {
        if (this.#closed || this.#localOpening || this.#localStopping) {
            throw connectionError("busy", "Pi Pocket is still starting or stopping.");
        }

        const before = this.#localExitId;
        const previous = this.#state.home.local;
        // A crash retry keeps the settings of the launcher that stopped. A manual Start
        // uses the saved choices, so it can also start after a configuration error.
        const settings = (retry ? recovery.settings : undefined) ?? this.#state.preferences.server;

        if (
            replace &&
            (!previous.owned ||
                !previous.settings ||
                sameLocalSettings(settings, previous.settings))
        ) {
            throw unavailable();
        }

        if (recovery) {
            clearTimeout(recovery.timer);
            recovery.timer = null;
            recovery.delay = 0;
        } else {
            this.#clearLocalRecovery();
            // Applying settings to a background server must not switch away from remote.
            this.#localSelection =
                !replace || this.#state.home.active?.mode === "local"
                    ? this.#switchAttempt()
                    : null;
        }

        const selection = this.#localSelection;

        this.#localOpening = true;
        this.#local({ status: "starting", owned: previous.owned, verified: false });

        try {
            let config = replace
                ? null
                : await this.callHost("local.inspect", { data: settings.data });
            const stale = () =>
                this.#closed ||
                (config?.launch
                    ? config.launch <= this.#localExitId
                    : before !== this.#localExitId);

            if (config?.status !== "running") {
                // A manual start or replacement checks first. A crash retry lets the
                // launcher check its own bind and report any configuration failure.
                if (!retry) {
                    await checkLocalFolders(settings);
                    await checkLocalPort(settings, replace ? previous.address : null);
                }

                if (stale()) {
                    return;
                }

                config = await this.callHost("local.open", { settings, replace }, 390000);
            }

            if (stale()) {
                return;
            }

            if (replace && validLocal(config) && config.status !== "running" && !config.owned) {
                this.#retireLocalPage();
            }

            if (!this.#local(config) || config.status !== "running") {
                throw connectionError(
                    "local",
                    config?.message || "Pi Pocket on this computer did not start.",
                );
            }

            if (!config.owned) {
                this.#clearLocalRecovery();
                this.#localLaunchSettings = undefined;
                this.#localReadyAt = null;
            } else if (config.launch && config.launch !== this.#localLaunch) {
                this.#localLaunch = config.launch;
                this.#localLaunchSettings = config.settings;
                this.#localReadyAt = performance.now();

                if (recovery && config.settings) {
                    recovery.settings = config.settings;
                }
            }

            const localView = { kind: "pocket", bridge: 1 };

            if (recovery) {
                // A background recovery must not replace a remote page, change the saved
                // choice, or take ownership of a console launcher that arrived meanwhile.
                if (
                    config.owned &&
                    selection &&
                    selection === this.#switched &&
                    !selection.signal.aborted &&
                    !this.#state.home.active
                ) {
                    if (this.#state.preferences.home.mode === "local") {
                        return this.#openConnection("local", config.address, localView);
                    }

                    return await this.#activate(
                        selection,
                        "local",
                        config.address,
                        localView,
                        stale,
                    );
                }

                return;
            }

            if (selection) {
                return await this.#activate(selection, "local", config.address, localView, stale);
            }
        } catch (error) {
            if (!this.#closed && before === this.#localExitId && error.code !== "canceled") {
                this.#log("local.start", "failed");
            }

            if (!this.#closed && this.#state.home.local.status === "starting") {
                this.#local(
                    previous.status === "running"
                        ? previous
                        : {
                              status: "error",
                              owned: false,
                              verified: false,
                              message: error.message,
                          },
                );
            }

            throw error;
        } finally {
            this.#localOpening = false;
            this.#scheduleLocalRetry();
        }
    }

    async #localStop() {
        if (
            (!this.#state.home.local.owned && !this.#localRecovery) ||
            this.#localOpening ||
            this.#localStopping
        ) {
            throw unavailable();
        }

        this.#localStopping = true;
        this.#clearLocalRecovery();
        this.#localExitId = Math.max(this.#localExitId, this.#localLaunch);
        this.#localLaunchSettings = undefined;
        this.#localReadyAt = null;
        this.#localSelection = null;

        try {
            const local = await this.callHost("local.stop", undefined, 30000);

            if (!validLocal(local) || local.status !== "stopped") {
                throw unavailable();
            }

            this.#retireLocalPage();
            this.#local(local);
        } finally {
            this.#localStopping = false;
        }
    }

    #localRestart() {
        if (this.#localOpening || !this.#state.home.local.verified) {
            throw unavailable();
        }

        return this.callHost("local.restart");
    }

    #clearStartupWork() {
        const startup = this.#startup;

        if (startup) {
            clearTimeout(startup.timer);
            startup.probe?.attempt.abort();
            startup.probe = null;
        }
    }

    #cancelStartup() {
        this.#clearStartupWork();
        this.#startup = null;
    }

    #scheduleStartup() {
        const startup = this.#startup;

        if (!startup) {
            return;
        }

        const prefs = this.#state.preferences.home;

        clearTimeout(startup.timer);

        if (!prefs.connectAtStartup) {
            if (startup.probe?.source !== "retry") {
                this.#cancelStartup();
            }
        } else if (!prefs.healthInterval) {
            if (startup.probe?.source === "background") {
                this.#clearStartupWork();
            }
        } else if (!startup.probe) {
            startup.timer = setTimeout(
                () => void this.#trySavedRemote("background").catch(() => {}),
                retryDelay(prefs, startup.failures),
            ).unref();
        }
    }

    async #trySavedRemote(source) {
        const startup = this.#startup;
        const attempt = new AbortController();

        this.#clearStartupWork();
        startup.probe = { attempt, source };

        try {
            const match = await this.#probe(startup.address, attempt, source === "background");

            if (attempt.signal.aborted) {
                throw connectionError("canceled", "The check was canceled.");
            }

            if (match.kind === "preview") {
                throw previewRequired();
            }

            // This mode and address are already saved. Open only after identity checks pass;
            // no asynchronous preference write can outlive a canceled startup.
            this.#startup = null;
            this.#openConnection("remote", startup.address, match);
        } finally {
            if (this.#startup === startup && startup.probe?.attempt === attempt) {
                startup.probe = null;
                startup.failures++;
                this.#scheduleStartup();
            }
        }
    }

    #monitor(delay) {
        clearTimeout(this.#timer);
        this.#checkingPage?.abort();
        const active = this.#state.home.active;
        const interval = this.#state.preferences.home.healthInterval;

        if (this.#closed || !active || !interval) {
            return;
        }

        this.#timer = setTimeout(
            () => void this.#health(active).catch(() => {}),
            delay ?? interval * 1000,
        ).unref();
    }

    async #health(active) {
        clearTimeout(this.#timer);
        this.#checkingPage?.abort();
        const test = new AbortController();
        const prefs = this.#state.preferences.home;
        const current = () => this.#state.home.active === active && !test.signal.aborted;

        this.#checkingPage = test;
        let delay;

        try {
            const match = await probeServer(
                active.address,
                { ...prefs, allowedOrigins: active.allowedOrigins },
                test.signal,
            );

            if (!current()) {
                return;
            }

            if (match.kind === "preview" && active.kind !== "preview" && !active.verifiedInView) {
                throw connectionError("identity", "The server no longer identifies as Pi Pocket.");
            }

            this.#failures = 0;
            active.status = "connected";

            // A reachability probe has no cookies. It neither promotes a preview nor treats an
            // expected anonymous sign-in page as connection loss after the in-view check.
            if (active.kind !== "preview" && match.kind !== "preview") {
                active.message = match.message;
            }

            this.#publish();
        } catch (error) {
            if (!current()) {
                return;
            }

            this.#failures++;

            if (this.#failures >= prefs.failureThreshold) {
                active.status = "reconnecting";
                active.message = error.message;
                this.#log("home.health", error.code || "network");
                this.#publish();
                delay = retryDelay(prefs, this.#failures);
            }
        } finally {
            if (current()) {
                this.#monitor(delay);
            }
        }
    }

    async #retry() {
        this.#failures = 0;
        const active = this.#state.home.active;

        if (this.#startup) {
            this.#checks?.abort();
            this.#startup.failures = 0;
            await this.#trySavedRemote("retry");
        } else if (active?.mode === "remote") {
            await this.#health(active);
        } else if (this.#state.preferences.home.remoteAddress) {
            await this.#connect(this.#state.preferences.home.remoteAddress);
        } else {
            throw unavailable();
        }
    }

    close() {
        this.#closed = true;
        this.#stopDiagnostics();
        this.#clearLocalRecovery();
        this.#cancelStartup();
        this.#checks?.abort();
        this.#switched?.abort();
        this.#monitor();

        for (const { timer, reject } of this.#pending.values()) {
            clearTimeout(timer);
            reject(unavailable());
        }

        this.#pending.clear();

        return this.#flushLog();
    }
}

function structuredCloneRules() {
    return {
        ...Object.fromEntries(
            Object.entries(preferenceRules).map(([key, rules]) => [key, { ...rules }]),
        ),
        home: { ...preferenceRules.home, allowedOrigins },
    };
}
