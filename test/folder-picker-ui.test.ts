// The folder picker's layout (New session: pick a folder), in a real Chromium: Runs on is pinned at the foot of the
// left column and does not scroll with the places, Manage computers… and Continue a Pi session… are in the bottom row
// after the check boxes, and the sheet is as tall as the screen allows, up to 800 px.
import {
    type App,
    cleanUp,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { newIdentity } from "../src/server/runner-link/secure-link.ts";
import { Chromium, type Json } from "../src/server/browser/cdp.ts";
import { findBrowser, profileFolder } from "../src/server/browser/discovery.ts";
import { createHandler } from "../src/server/http.ts";

const executable = findBrowser();
const real = {
    skip: executable === undefined ? "no Chromium-based browser on this machine" : false,
} as const;

let app: App;
let server: Server;
let browser: Chromium | undefined;
let base = "";

type Box = { top: number; bottom: number; left: number; right: number; height: number };

/** A page of its own, with its own cookies, signed in as the owner, at a screen of `width` x `height`. */
async function openPage(width: number, height: number, mobile = false) {
    const connection = browser!.connection;
    const context = await connection.send("Target.createBrowserContext");
    const target = await connection.send("Target.createTarget", {
        url: "about:blank",
        browserContextId: context.browserContextId,
    });
    const { sessionId } = await connection.send("Target.attachToTarget", {
        targetId: target.targetId,
        flatten: true,
    });
    const send = (method: string, params: Record<string, unknown> = {}): Promise<Json> =>
        connection.send(method, params, sessionId);

    const evaluate = async <T>(expression: string): Promise<T> => {
        const result = await send("Runtime.evaluate", {
            expression,
            returnByValue: true,
            awaitPromise: true,
        });

        if (result.exceptionDetails !== undefined) {
            throw new Error(String(result.exceptionDetails.exception?.description));
        }

        return result.result.value as T;
    };

    const emulate = (w: number, h: number, phone = false) =>
        send("Emulation.setDeviceMetricsOverride", {
            width: w,
            height: h,
            deviceScaleFactor: phone ? 2 : 1,
            mobile: phone,
        });

    const resize = async (w: number, h: number, phone = false) => {
        await emulate(w, h, phone);
        await until(
            async () =>
                (await evaluate<number[]>("[innerWidth, innerHeight]")).join() === `${w},${h}`,
            `a ${w}x${h} screen`,
        );
    };

    await send("Page.enable");

    // A phone has a touch screen: the app reads `(pointer: coarse)` as it loads, so this comes before it.
    if (mobile) {
        await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    }

    // Before the app loads: a phone's screen without the app's viewport (about:blank) is not 390 px wide.
    await emulate(width, height, mobile);

    const go = async (url: string) => {
        await send("Page.navigate", { url });
        await until(
            async () => (await evaluate<string>("document.readyState")) === "complete",
            url,
        );
    };

    await go(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await go(`${base}/`);
    // Signed in, the app's modules running, and the linked computer known.
    await until(
        () =>
            evaluate<boolean>(
                `import("/store.js").then(({ store }) => Boolean(store.state.me && store.state.server && store.state.runners.length > 0))`,
            ),
        "the signed-in app",
    );
    await resize(width, height, mobile);

    /** The bounding box of the first element that matches `selector`, or null. */
    const box = (selector: string) =>
        evaluate<Box | null>(`(() => {
            const found = document.querySelector(${JSON.stringify(selector)});
            if (!found) return null;
            const { top, bottom, left, right, height } = found.getBoundingClientRect();
            return { top, bottom, left, right, height };
        })()`);

    /** Opens the folder picker in `mode` and waits for it to show its places. */
    const openPicker = async (mode: "new" | "change") => {
        await evaluate(
            `import("/store.js").then(({ openSheet }) => { openSheet({ type: "cwd", mode: ${JSON.stringify(mode)} }); })`,
        );
        await until(
            () =>
                evaluate<boolean>(
                    `Boolean(document.querySelector(".sheet.folder-sheet .fp-places .fp-place"))`,
                ),
            "the folder picker",
        );
        // The sheet's opening animation (a scale) done: until then its box is not its size.
        await until(
            () =>
                evaluate<boolean>(
                    `document.querySelector(".sheet.folder-sheet").getAnimations().every((each) => each.playState !== "running")`,
                ),
            "the sheet at rest",
        );
    };

    /** Watches the JSON sent to an API route, without changing the requests. */
    const postsTo = async (path: string) => {
        const bodies: Record<string, unknown>[] = [];

        connection.listen(sessionId, (method, { request }) => {
            if (
                method === "Network.requestWillBeSent" &&
                request.url === `${base}/api/${path}` &&
                request.method === "POST"
            ) {
                bodies.push(JSON.parse(request.postData));
            }
        });
        await send("Network.enable");

        return bodies;
    };

    return {
        evaluate,
        resize,
        box,
        openPicker,
        postsTo,
        sheet: () =>
            evaluate<Json>(
                `import("/store.js").then(({ store }) => store.state.sheet && { type: store.state.sheet.type, mode: store.state.sheet.mode, view: store.state.sheet.view })`,
            ),
        close: () => {
            connection.unlisten(sessionId);

            return connection.send("Target.disposeBrowserContext", context);
        },
    };
}

/** The visible texts of the direct parts of `selector`, in their order. */
const partsOf = (selector: string) =>
    `[...document.querySelector(${JSON.stringify(selector)}).children].map((each) => each.textContent.trim())`;

before(async () => {
    if (executable === undefined) {
        return;
    }

    app = await openApp(scriptedModel());
    app.config.addRunner("Laptop", owner(app).id, newIdentity().publicKey);
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await Chromium.launch(
        executable,
        profileFolder(executable, mkdtempSync(join(root, "folder-picker-ui-"))),
        [],
    );
});

after(async () => {
    browser?.kill();
    await browser?.exited;
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test("Runs on is pinned under the places, and the links are in the bottom row", real, async () => {
    const page = await openPage(1280, 1000);

    try {
        await page.openPicker("new");

        // 1. Runs on: in the left column, not among the places, with this server and the linked computer.
        assert.equal(
            await page.evaluate<boolean>(`Boolean(document.querySelector(".fp-side > .fp-runs"))`),
            true,
            "Runs on is in the left column",
        );
        assert.equal(
            await page.evaluate<boolean>(`Boolean(document.querySelector(".fp-places .fp-runs"))`),
            false,
            "Runs on is not among the places",
        );
        assert.deepEqual(await page.evaluate<string[]>(partsOf(".fp-runs")), [
            "Runs on",
            "This server",
            "Laptop",
        ]);

        // 2. The places hold no Runs on and no link.
        assert.equal(
            await page.evaluate<boolean>(
                `document.querySelector(".fp-places").textContent.includes("Runs on")`,
            ),
            false,
            "no Runs on among the places",
        );
        assert.equal(
            await page.evaluate<number>(`document.querySelectorAll(".fp-places .fp-link").length`),
            0,
            "no link among the places",
        );

        // 3. The bottom row: the check boxes, then the links.
        assert.deepEqual(await page.evaluate<string[]>(partsOf(".fp-options")), [
            "Own git worktree",
            "Start subagents and linked teammates on other computers",
            "Show hidden",
            "Manage computers…",
            "Continue a Pi session…",
        ]);

        // 4. As tall as the screen allows, up to 800 px; Runs on between the places and the column's foot.
        assert.ok(
            Math.abs((await page.box(".sheet.folder-sheet"))!.height - 800) <= 1,
            "800 px high on a 1000 px screen",
        );

        const places = (await page.box(".fp-places"))!;
        const runs = (await page.box(".fp-runs"))!;
        const side = (await page.box(".fp-side"))!;

        assert.ok(runs.top >= places.bottom - 0.5, "Runs on starts under the places");
        assert.ok(runs.bottom <= side.bottom + 0.5, "Runs on ends inside the left column");

        await page.resize(1280, 700);
        await until(
            async () => Math.abs((await page.box(".sheet.folder-sheet"))!.height - 602) <= 1,
            "602 px high on a 700 px screen (86dvh)",
        );

        // 6. Manage computers… opens Access, Computer.
        await page.evaluate(
            `[...document.querySelectorAll(".fp-options .fp-link")].find((each) => each.textContent.trim() === "Manage computers…").click()`,
        );
        await until(async () => {
            const sheet = (await page.sheet()) as { type?: string; view?: string } | null;

            return sheet?.type === "access" && sheet.view === "computer";
        }, "the Access sheet, Computer");
    } finally {
        await page.close();
    }
});

test("Runs on stays where it is while the places scroll", real, async () => {
    // More favorites than a low screen's left column shows.
    for (let index = 0; index < 24; index += 1) {
        await app.folderFavorites.set(owner(app), {
            path: `/tmp/folder-picker-favorite-${index}`,
            starred: true,
        });
    }

    const page = await openPage(1280, 420);

    try {
        await page.openPicker("new");
        await until(
            () =>
                page.evaluate<boolean>(
                    `(() => { const places = document.querySelector(".fp-places"); return places.scrollHeight > places.clientHeight; })()`,
                ),
            "the places overflow",
        );

        const was = (await page.box(".fp-runs"))!;

        await page.evaluate(
            `(() => { const places = document.querySelector(".fp-places"); places.scrollTop = places.scrollHeight; })()`,
        );
        await until(
            () =>
                page.evaluate<boolean>(
                    `(() => { const places = document.querySelector(".fp-places"); return places.scrollTop > 0 && places.scrollTop + places.clientHeight >= places.scrollHeight - 1; })()`,
                ),
            "the places scrolled to their end",
        );

        const now = (await page.box(".fp-runs"))!;

        assert.equal(now.top, was.top, "Runs on did not move");

        const shown = await page.evaluate<Box>(`(() => {
            const button = [...document.querySelectorAll(".fp-runs .fp-place")].find((each) => each.textContent.trim() === "This server");
            const { top, bottom, left, right, height } = button.getBoundingClientRect();
            return { top, bottom, left, right, height };
        })()`);
        const side = (await page.box(".fp-side"))!;

        assert.ok(
            shown.top >= now.top - 0.5 && shown.bottom <= side.bottom + 0.5,
            "This server is still in view",
        );
    } finally {
        await page.close();

        for (let index = 0; index < 24; index += 1) {
            await app.folderFavorites.set(owner(app), {
                path: `/tmp/folder-picker-favorite-${index}`,
                starred: false,
            });
        }
    }
});

/** Clicks the first element that matches `selector`, and waits for one to show: helpers for the extra folders' tests. */
function controls(page: Awaited<ReturnType<typeof openPage>>) {
    const click = (selector: string) =>
        page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const waitFor = (selector: string) =>
        until(
            () =>
                page.evaluate<boolean>(
                    `Boolean(document.querySelector(${JSON.stringify(selector)}))`,
                ),
            selector,
        );
    const count = (selector: string) =>
        page.evaluate<number>(`document.querySelectorAll(${JSON.stringify(selector)}).length`);

    /** Opens Choose an extra folder with `open`, and takes the folder it opens in with its Open, or after `before`. */
    const choose = async (open: string, before?: () => Promise<unknown>) => {
        await click(open);
        await waitFor('[aria-label="Choose an extra folder"] .fp-buttons .primary:not(:disabled)');
        await before?.();
        await click('[aria-label="Choose an extra folder"] .fp-buttons .primary');
    };

    return { click, waitFor, count, choose };
}

test("New session saves the switch only when its checkbox is ticked", real, async () => {
    const page = await openPage(1280, 1000);
    const { click, waitFor } = controls(page);
    const checkbox = ".fp-elsewhere input";
    const opened = () =>
        page.evaluate<number | null>(
            `import("/store.js").then(({ store }) => store.state.sheet === null ? (store.state.view.conversation?.id ?? null) : null)`,
        );

    try {
        const posts = await page.postsTo("sessions");
        let previous = await opened();

        for (const on of [false, true]) {
            await page.openPicker("new");
            await waitFor(`${checkbox}:not(:checked)`);
            await waitFor(".folder-sheet .fp-buttons .primary:not(:disabled)");

            if (on) {
                await click(checkbox);
                await waitFor(`${checkbox}:checked`);
            }

            await click(".folder-sheet .fp-buttons .primary");
            await until(async () => {
                const id = await opened();

                return id !== null && id !== previous;
            }, "the new session open");
            previous = await opened();
            assert.equal(app.otherComputers(previous as unknown as ConversationId), on);
        }

        assert.equal(posts.length, 2);
        assert.equal(
            Object.hasOwn(posts[0]!, "otherComputers"),
            false,
            "the unticked flag is omitted",
        );
        assert.equal(posts[1]!.otherComputers, true, "the ticked flag is true");
    } finally {
        await page.close();
    }
});

test("a favorite's shortcut starts with the checkbox's latest value", real, async () => {
    await app.folderFavorites.set(owner(app), { path: work, starred: true });
    const page = await openPage(1280, 1000);
    const { click, waitFor } = controls(page);

    try {
        const posts = await page.postsTo("sessions");

        await page.openPicker("new");
        await waitFor(".fp-place .fp-key");
        await click(".fp-elsewhere input");
        await waitFor(".fp-elsewhere input:checked");
        await page.evaluate(`import("/ui.js").then(async ({ APPLE }) => {
            // After the paint, the picker has had time to update its keyboard listener.
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            dispatchEvent(new KeyboardEvent("keydown", {
                code: "Digit1", ctrlKey: !APPLE, metaKey: APPLE, cancelable: true,
            }));
        })`);
        await until(() => posts.length > 0, "the favorite's session request");
        assert.equal(posts[0]!.cwd, work);
        assert.equal(posts[0]!.otherComputers, true);
    } finally {
        await page.close();
        await app.folderFavorites.set(owner(app), { path: work, starred: false });
    }
});

test(
    "the switch is offered only to people who can steer and start on at least two computers",
    real,
    async () => {
        const page = await openPage(1280, 1000);

        try {
            assert.deepEqual(
                await page.evaluate(`import("/store.js").then(({ store, otherComputersOffered }) => {
                const { me, runners, server } = store.state;
                const { mayStart, ...runner } = runners[0];
                const offeredWith = (patch) => {
                    store.set({ server, me, runners: [runner], ...patch });
                    return otherComputersOffered();
                };
                try {
                    return {
                        serverAndLaptop: offeredWith({}),
                        noLaptop: offeredWith({ runners: [] }),
                        blockedLaptop: offeredWith({ runners: [{ ...runner, mayStart: false }] }),
                        blockedServer: offeredWith({ me: { ...me, mayStart: false } }),
                        twoRunners: offeredWith({ me: { ...me, mayStart: false }, runners: [runner, { ...runner, id: "another" }] }),
                        noExtension: offeredWith({ server: { ...server, extensions: [] } }),
                        cannotSteer: offeredWith({ me: { ...me, prompts: false } }),
                        scoped: offeredWith({ me: { ...me, sessions: [] } }),
                    };
                } finally {
                    store.set({ me, runners, server });
                }
            })`),
                {
                    serverAndLaptop: true,
                    noLaptop: false,
                    blockedLaptop: false,
                    blockedServer: false,
                    twoRunners: true,
                    noExtension: false,
                    cannotSteer: false,
                    scoped: false,
                },
            );
            await page.evaluate(`import("/store.js").then(({ store }) => {
            store.set({ runners: store.state.runners.map((runner) => ({ ...runner, mayStart: false })) });
        })`);
            await page.openPicker("new");
            assert.equal(
                await controls(page).count(".fp-elsewhere"),
                0,
                "no switch with only this server",
            );
        } finally {
            await page.close();
        }
    },
);

/** Opens Manage session for `id` once its view has arrived. */
async function openWorkspaceMenu(page: Awaited<ReturnType<typeof openPage>>, id: ConversationId) {
    await page.evaluate(`import("/store.js").then(({ navigate }) => navigate(${Number(id)}))`);
    await until(
        () =>
            page.evaluate<boolean>(
                `import("/store.js").then(({ store }) => store.state.view.conversation?.id === ${Number(id)})`,
            ),
        "the session open",
    );
    await page.evaluate(
        `import("/store.js").then(({ openSheet }) => openSheet({ type: "menu", section: "manage" }))`,
    );
}

test("the session menu switches other computers on and off without closing", real, async () => {
    const id = await newSession(app);
    const page = await openPage(1280, 900);
    const { click, waitFor } = controls(page);
    const row = ".other-computers-setting";

    const expectOn = async (on: boolean) => {
        await until(() => app.otherComputers(id) === on, `the saved switch to be ${on}`);
        await waitFor(`${row}[aria-pressed="${on}"]`);
        assert.deepEqual(await page.evaluate<string[]>(partsOf(row)), [
            "Start subagents and linked teammates on other computers",
            on ? "On" : "Off",
        ]);
    };

    try {
        await openWorkspaceMenu(page, id);
        await waitFor(`.extra-folders-settings + ${row}`);
        await expectOn(false);
        await click(row);
        await expectOn(true);
        await click(row);
        await expectOn(false);

        // A refused change goes to the app's notices rather than changing the row or closing the menu.
        await page.evaluate(`(() => {
            const send = window.fetch;
            window.fetch = (path, init) => {
                if (path === "/api/c/${Number(id)}/other-computers") {
                    window.fetch = send;
                    return Promise.resolve(Response.json({ error: "The turn changed." }, { status: 409 }));
                }
                return send(path, init);
            };
        })()`);
        await click(row);
        await until(
            () =>
                page.evaluate<boolean>(
                    `import("/store.js").then(({ store }) => store.state.notices.some((notice) => notice.level === "error" && notice.message === "The turn changed."))`,
                ),
            "the refusal notice",
        );
        await expectOn(false);
    } finally {
        await page.close();
    }
});

test(
    "the session menu keeps an enabled switch visible without an offer, but respects edit rights",
    real,
    async () => {
        const id = await newSession(app);

        await app.commands.otherComputers(id, owner(app), true);
        const page = await openPage(1280, 900);
        const { click, count, waitFor } = controls(page);
        const row = ".other-computers-setting";
        const patch = (script: string) =>
            page.evaluate(`import("/store.js").then(({ store }) => { ${script} })`);

        try {
            await openWorkspaceMenu(page, id);
            await waitFor(`${row}[aria-pressed="true"]:enabled`);
            await patch(`
            const { me, view } = store.state;
            const { canChangeFolders, ...conversation } = view.conversation;
            store.set({ me: { ...me, mayStart: false }, view: { ...view, conversation } });
        `);
            await waitFor(`${row}[aria-pressed="true"]:disabled`);
            await click(row);
            assert.equal(app.otherComputers(id), true, "a disabled row does not switch it off");

            await patch(`
            const { me, view } = store.state;
            store.set({ view: { ...view, conversation: { ...view.conversation, canChangeFolders: true }, turns: { on: true, driver: me.id, asks: [] } } });
        `);
            await waitFor(`${row}:enabled`);
            await patch(
                `store.set(({ view }) => ({ view: { ...view, turns: { ...view.turns, driver: "someone-else" } } }));`,
            );
            await waitFor(`${row}:disabled`);
            await patch(
                `store.set(({ view }) => ({ view: { ...view, turns: { ...view.turns, on: false } } }));`,
            );
            await waitFor(`${row}:enabled`);
            await click(row);
            await until(() => !app.otherComputers(id), "the switch off even without an offer");
            await until(async () => (await count(row)) === 0, "no row while off and not offered");

            await patch(`store.set(({ me }) => ({ me: { ...me, mayStart: true } }));`);
            await waitFor(`${row}[aria-pressed="false"]`);
            // PiP's own conversation is a session to the page, and has no such switch.
            await patch(
                `store.set(({ view }) => ({ view: { ...view, conversation: { ...view.conversation, pip: true } } }));`,
            );
            await until(async () => (await count(row)) === 0, "no row in PiP's menu");
            await patch(
                `store.set(({ view }) => ({ view: { ...view, conversation: { ...view.conversation, pip: undefined } } }));`,
            );
            await waitFor(`${row}[aria-pressed="false"]`);
            await patch(
                `store.set(({ view }) => ({ view: { ...view, conversation: { ...view.conversation, kind: "subagent" } } }));`,
            );
            await until(async () => (await count(row)) === 0, "no row in a subagent's menu");
        } finally {
            await page.close();
        }
    },
);

/** Turns Appearance's Extra folders on in this page: the picker shows them among its places. */
const extrasOn = `import("/theme.js").then(({ setPrefs }) => { setPrefs({ pickerExtraFolders: true }); })`;

test(
    "extra folders can be added and removed in New session and in session settings",
    real,
    async () => {
        const page = await openPage(1280, 1000);
        const { click, waitFor, count, choose } = controls(page);

        /** In the picker: one extra folder more, as a row among the places. */
        const addInPicker = async () => {
            const rows = await count(".fp-places .fp-extra");

            await choose(".fp-places .fp-extra-add", async () => {
                assert.equal(
                    await count(".fp-elsewhere"),
                    0,
                    "no switch when picking an extra folder",
                );
            });
            await until(
                async () => (await count(".fp-places .fp-extra")) === rows + 1,
                "the extra folder among the places",
            );
        };

        /** In the session's sheet: one extra folder more, in its list. */
        const addInSheet = async () => {
            await choose(".extra-folders .extra-folder-add");
            await waitFor(".extra-folders .extra-folder-remove");
        };

        try {
            await page.evaluate(extrasOn);
            await page.openPicker("new");
            await addInPicker();
            await click(".fp-places .fp-extra .fp-extra-remove");
            await until(
                async () => (await count(".fp-places .fp-extra")) === 0,
                "the extra folder removed",
            );
            await addInPicker();
            await click(".folder-sheet .fp-buttons .primary");
            await until(
                () =>
                    app
                        .sessions()
                        .some(
                            (session) =>
                                app.sessionMeta(session.id as ConversationId)?.extraFolders
                                    ?.length === 1,
                        ),
                "the saved extra folder",
            );
            await until(
                () =>
                    page.evaluate<boolean>(
                        `import("/store.js").then(({ store }) => store.state.view.conversation?.extraFolders?.length === 1)`,
                    ),
                "the extra folder in session info",
            );
            await page.evaluate(
                `import("/store.js").then(({ openSheet }) => openSheet({ type: "menu", section: "manage" }))`,
            );
            await waitFor(".extra-folders-settings");
            await click(".extra-folders-settings");
            await waitFor(".extra-folders .extra-folder-remove");
            await click(".extra-folders .extra-folder-remove");
            await until(
                () =>
                    page.evaluate<boolean>(
                        `!document.querySelector('.extra-folders .extra-folder-remove')`,
                    ),
                "the folder to be removed",
            );
            await page.evaluate(`(() => {
            const select = document.querySelector('.extra-folders select');
            select.value = 'read-write';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
            await addInSheet();
            await until(
                () =>
                    page.evaluate<boolean>(
                        `import("/store.js").then(({ store }) => store.state.view.conversation?.extraFolders?.[0]?.access === "read-write")`,
                    ),
                "the read-write grant in session info",
            );
        } finally {
            await page.close();
        }
    },
);

test("with Appearance's Extra folders off, the picker shows none", real, async () => {
    const page = await openPage(1280, 1000);

    try {
        await page.openPicker("new");

        assert.equal(
            await page.evaluate<number>(`document.querySelectorAll(".fp-extra-add").length`),
            0,
            "no Add folder…",
        );
        assert.deepEqual(
            await page.evaluate<string[]>(
                `[...document.querySelectorAll(".fp-places-title")].map((each) => each.textContent.trim()).filter((text) => text === "Extra folders")`,
            ),
            [],
            "no Extra folders title",
        );
        assert.equal(
            await page.evaluate<string>(
                `document.querySelector(".fp-main").nextElementSibling.className`,
            ),
            "fp-foot",
            "Folder: … is right under the list",
        );
    } finally {
        await page.close();
    }
});

test(
    "with Appearance's Extra folders on, they are the last places, and Open saves them",
    real,
    async () => {
        // A session before: the places have a Recent.
        await newSession(app);

        const page = await openPage(1280, 1000);
        const { click, count, choose } = controls(page);
        /** The extra folders' rows: each one's access word and its remove button's label. */
        const rows = () =>
            page.evaluate<{ access: string; remove: string }[]>(
                `[...document.querySelectorAll(".fp-places .fp-extra")].map((row) => ({ access: row.querySelector(".fp-extra-access").textContent.trim(), remove: row.querySelector(".fp-extra-remove").getAttribute("aria-label") }))`,
            );

        try {
            await page.evaluate(extrasOn);
            await page.openPicker("new");

            // 1. The section ends the places, after Recent, with its title also while it has no folder.
            assert.deepEqual(
                await page.evaluate<string[]>(
                    `[...document.querySelectorAll("nav.fp-places > .fp-places-title")].map((each) => each.textContent.trim())`,
                ),
                ["Recent", "Extra folders"],
            );
            assert.equal(
                await page.evaluate<string>(
                    `(() => { const title = [...document.querySelectorAll("nav.fp-places > .fp-places-title")].find((each) => each.textContent.trim() === "Extra folders"); return title.previousElementSibling.textContent.trim(); })()`,
                ),
                "work",
                "the title comes right after Recent's folder",
            );
            assert.equal(
                await page.evaluate<boolean>(
                    `document.querySelector("nav.fp-places").lastElementChild.matches("button.fp-place.fp-extra-add")`,
                ),
                true,
                "Add folder… is the last row",
            );
            assert.equal(await count(".fp-places .fp-extra"), 0);

            // 2. Add gives a row that reads only; a tap on Read gives Write.
            await choose(".fp-places .fp-extra-add");
            await until(async () => (await count(".fp-places .fp-extra")) === 1, "a row");

            const [first] = await rows();

            assert.equal(first!.access, "Read");
            assert.match(first!.remove, /^Remove /);

            const path = first!.remove.slice("Remove ".length);

            assert.equal(
                await page.evaluate<string>(
                    `document.querySelector(".fp-extra-access").getAttribute("aria-label")`,
                ),
                `Read only: ${path}. Switch to read and write`,
            );
            await click(".fp-places .fp-extra .fp-extra-access");
            await until(async () => (await rows())[0]?.access === "Write", "Write after a tap");
            assert.equal(
                await page.evaluate<string>(
                    `document.querySelector(".fp-extra-access").getAttribute("aria-label")`,
                ),
                `Read and write: ${path}. Switch to read only`,
            );

            // 3. The same folder again: the notice, and no second row.
            await choose(".fp-places .fp-extra-add");
            await until(
                () =>
                    page.evaluate<boolean>(
                        `import("/store.js").then(({ store }) => store.state.notices.some((each) => each.message === "This extra folder is already added."))`,
                    ),
                "the notice",
            );
            assert.equal(await count(".fp-places .fp-extra"), 1);

            // 4. A second folder (the computer's top), removed again before Open.
            await choose(".fp-places .fp-extra-add", async () => {
                await click(
                    `[aria-label="Choose an extra folder"] .fp-places .fp-place[title="/"]`,
                );
                await until(
                    () =>
                        page.evaluate<boolean>(
                            `[...document.querySelectorAll('[aria-label="Choose an extra folder"] .fp-target .mono')].some((each) => each.textContent.trim() === "/")`,
                        ),
                    "the computer's top in the picker",
                );
            });
            await until(async () => (await count(".fp-places .fp-extra")) === 2, "two rows");
            assert.deepEqual(
                (await rows()).map((each) => each.access),
                ["Write", "Read"],
            );
            await click(`.fp-places .fp-extra-remove[aria-label="Remove /"]`);
            await until(async () => (await count(".fp-places .fp-extra")) === 1, "one row");

            // 5. Open: the session keeps the one folder, read and write.
            await click(".folder-sheet .fp-buttons .primary");

            const opened = () =>
                page.evaluate<number | null>(
                    `import("/store.js").then(({ store }) => store.state.sheet === null ? (store.state.view.conversation?.id ?? null) : null)`,
                );

            await until(async () => (await opened()) !== null, "the new session open");
            assert.deepEqual(
                app.sessionMeta((await opened()) as unknown as ConversationId)?.extraFolders,
                [{ path, access: "read-write" }],
            );
        } finally {
            await page.close();
        }
    },
);

test(
    "Appearance's Extra folders switch turns the picker's extra folders on and off",
    real,
    async () => {
        const page = await openPage(1280, 1000);
        const { click, waitFor } = controls(page);
        const on = () =>
            page.evaluate<boolean>(
                `import("/theme.js").then(({ prefs }) => prefs().pickerExtraFolders)`,
            );
        const extras = '.sheet [role="switch"][aria-label="Extra folders"]';

        try {
            assert.equal(await on(), false, "off by default");
            await page.evaluate(
                `import("/store.js").then(({ openSheet }) => { openSheet({ type: "appearance" }); })`,
            );
            await waitFor(extras);
            assert.equal(
                await page.evaluate<string>(
                    `document.querySelector(${JSON.stringify(extras)}).closest(".sheet-list").previousElementSibling.textContent.trim()`,
                ),
                "New session",
            );
            await click(extras);
            await until(on, "on");
            assert.equal(
                await page.evaluate<boolean>(
                    `JSON.parse(localStorage.getItem("pocket.appearance")).pickerExtraFolders`,
                ),
                true,
                "saved in this browser",
            );
            await click(extras);
            await until(async () => (await on()) === false, "off");
        } finally {
            await page.close();
        }
    },
);

test(
    "Extra folders added, then turned off in Appearance, do not go with the session",
    real,
    async () => {
        const page = await openPage(1280, 1000);
        const { click, count, choose } = controls(page);
        const before = new Set(app.sessions().map((session) => String(session.id)));

        try {
            await page.evaluate(extrasOn);
            await page.openPicker("new");
            await choose(".fp-places .fp-extra-add");
            await until(async () => (await count(".fp-places .fp-extra")) === 1, "a row");
            await page.evaluate(
                `import("/theme.js").then(({ setPrefs }) => { setPrefs({ pickerExtraFolders: false }); })`,
            );
            await until(
                async () => (await count(".fp-places .fp-extra-add")) === 0,
                "the section gone",
            );
            await click(".folder-sheet .fp-buttons .primary");
            await until(
                () => app.sessions().some((session) => !before.has(String(session.id))),
                "the new session",
            );

            const made = app.sessions().find((session) => !before.has(String(session.id)))!;

            assert.equal(app.sessionMeta(made.id as ConversationId)?.extraFolders, undefined);
        } finally {
            await page.close();
        }
    },
);

test(
    "on a phone, each extra folder's access sits close under its own name, apart from the next",
    real,
    async () => {
        // A session before: the places have a Recent, and on a phone they scroll, as they do for most people.
        await newSession(app);

        const page = await openPage(390, 844, true);
        const { click, count, choose } = controls(page);

        try {
            await page.evaluate(extrasOn);
            await page.openPicker("new");
            await choose(".fp-places .fp-extra-add");
            await until(async () => (await count(".fp-places .fp-extra")) === 1, "one row");
            // The second: the computer's top.
            await choose(".fp-places .fp-extra-add", async () => {
                await click(
                    `[aria-label="Choose an extra folder"] .fp-places .fp-place[title="/"]`,
                );
                await until(
                    () =>
                        page.evaluate<boolean>(
                            `[...document.querySelectorAll('[aria-label="Choose an extra folder"] .fp-target .mono')].some((each) => each.textContent.trim() === "/")`,
                        ),
                    "the computer's top in the picker",
                );
            });
            await until(async () => (await count(".fp-places .fp-extra")) === 2, "two rows");

            const [first, second] = await page.evaluate<
                { name: Box; access: Box; remove: Box }[]
            >(`[...document.querySelectorAll(".fp-places .fp-extra")].map((row) => {
                const box = (selector) => {
                    const { top, bottom, left, right, height } = row.querySelector(selector).getBoundingClientRect();
                    return { top, bottom, left, right, height };
                };
                return { name: box(".fp-extra-name"), access: box(".fp-extra-access"), remove: box(".fp-extra-remove") };
            })`);
            const centre = (box: Box) => (box.top + box.bottom) / 2;

            assert.equal(
                await page.evaluate<boolean>(
                    `(() => { const places = document.querySelector(".fp-places"); return places.scrollHeight > places.clientHeight; })()`,
                ),
                true,
                "the places scroll",
            );

            for (const row of [first!, second!]) {
                assert.ok(
                    row.access.height >= 32,
                    `a finger's target: ${row.access.height} px high`,
                );
                assert.ok(
                    row.remove.height >= 32,
                    `a finger's target: ${row.remove.height} px high`,
                );
                assert.ok(
                    row.name.bottom <= centre(row.access) && centre(row.name) < row.access.top,
                    "the name is on the line above its access",
                );
            }

            // Grouped: an access word is clearly nearer its own name than the next folder's name.
            const d1 = centre(first!.access) - centre(first!.name);
            const d2 = centre(second!.name) - centre(first!.access);

            assert.ok(d2 >= d1 + 8, `name to access ${d1} px, access to the next name ${d2} px`);
        } finally {
            await page.close();
        }
    },
);

test("moving a session: no Runs on, no links, no worktree", real, async () => {
    const id = await newSession(app);
    const page = await openPage(1280, 900);

    try {
        await page.evaluate(`import("/store.js").then(({ navigate }) => navigate(${Number(id)}))`);
        await until(
            () =>
                page.evaluate<boolean>(
                    `import("/store.js").then(({ store }) => store.state.view.conversation?.id === ${Number(id)})`,
                ),
            "the session open",
        );
        // Appearance's Extra folders on: still none for a session that moves.
        await page.evaluate(extrasOn);
        await page.openPicker("change");

        // 7.
        assert.equal(
            await page.evaluate<number>(
                `document.querySelectorAll(".fp-extra-add, .fp-extra").length`,
            ),
            0,
            "no extra folders when moving",
        );
        assert.equal(
            await page.evaluate<number>(`document.querySelectorAll(".fp-runs").length`),
            0,
        );
        assert.equal(
            await page.evaluate<number>(`document.querySelectorAll(".fp-link").length`),
            0,
        );
        assert.equal(await controls(page).count(".fp-elsewhere"), 0, "no switch when moving");
        assert.deepEqual(await page.evaluate<string[]>(partsOf(".fp-options")), ["Show hidden"]);
    } finally {
        await page.close();
    }
});

test(
    "on a phone, nothing is wider than the screen, and Cancel and Open have a row of their own",
    real,
    async () => {
        const page = await openPage(390, 844, true);

        try {
            await page.openPicker("new");

            // 8.
            const width = await page.evaluate<number>("innerWidth");

            assert.ok(
                (await page.evaluate<number>("document.documentElement.scrollWidth")) <= width,
                "the page does not scroll sideways",
            );

            const past = await page.evaluate<string[]>(
                `[...document.querySelectorAll(".fp-foot *")].filter((each) => each.getBoundingClientRect().right > innerWidth + 0.5).map((each) => each.className || each.tagName)`,
            );

            assert.deepEqual(past, [], "nothing in the bottom ends past the screen");
            assert.equal(
                await page.evaluate<boolean>(`(() => {
                    const boxes = [...document.querySelectorAll(".fp-options > *")].map((each) => each.getBoundingClientRect());
                    return boxes.every((a, index) => boxes.slice(index + 1).every((b) =>
                        a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top
                    ));
                })()`),
                true,
                "the options do not overlap",
            );

            const options = (await page.box(".fp-options"))!;
            const buttons = (await page.box(".fp-buttons"))!;

            assert.ok(buttons.top >= options.bottom - 0.5, "Cancel and Open are under the options");
            assert.deepEqual(await page.evaluate<string[]>(partsOf(".fp-buttons")), [
                "Cancel",
                "Open",
            ]);
        } finally {
            await page.close();
        }
    },
);
