// Prepare and drive only the disposable installer smoke.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { inflateSync } from "node:zlib";
import { downloadFixture } from "./window-fixture.mjs";

const [command, file, mode, ...rest] = process.argv.slice(2);

// Decode an 8-bit RGB or RGBA PNG without interlacing, as screencapture and System.Drawing write it.
export function readPng(file) {
    const data = readFileSync(file);
    let offset = 8;
    let width;
    let height;
    let channels;
    const parts = [];

    while (offset < data.length) {
        const length = data.readUInt32BE(offset);
        const type = data.toString("latin1", offset + 4, offset + 8);
        const body = data.subarray(offset + 8, offset + 8 + length);

        if (type === "IHDR") {
            width = body.readUInt32BE(0);
            height = body.readUInt32BE(4);
            channels = { 2: 3, 6: 4 }[body[9]];

            if (body[8] !== 8 || !channels || body[12] !== 0) {
                throw new Error(`${file} is not an 8-bit RGB or RGBA PNG without interlacing`);
            }
        } else if (type === "IDAT") {
            parts.push(body);
        } else if (type === "IEND") {
            break;
        }

        offset += 12 + length;
    }

    const raw = inflateSync(Buffer.concat(parts));
    const stride = width * channels;
    const pixels = Buffer.alloc(height * stride);

    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        const out = pixels.subarray(y * stride, (y + 1) * stride);
        const above = y ? pixels.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);

        for (let x = 0; x < stride; x++) {
            const a = x >= channels ? out[x - channels] : 0;
            const b = above[x];
            const c = x >= channels ? above[x - channels] : 0;
            const p = a + b - c;
            const pa = Math.abs(p - a);
            const pb = Math.abs(p - b);
            const pc = Math.abs(p - c);
            const predictor = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][
                filter
            ];

            out[x] = (line[x] + predictor) & 255;
        }
    }

    return {
        width,
        height,
        at(x, y) {
            const i = (Math.round(y) * width + Math.round(x)) * channels;

            return [pixels[i], pixels[i + 1], pixels[i + 2]];
        },
    };
}

// How much magenta shows: no theme ground has red and blue well above green.
const magenta = ([r, g, b]) => Math.min(r, b) - g;

function median(colors) {
    return [0, 1, 2].map((channel) => {
        const values = colors.map((color) => color[channel]).sort((a, b) => a - b);

        return values[values.length >> 1];
    });
}

// The window's ground (the middle of the page) and, with band > 0, the rows under the window's own buttons. See-through
// on: the magenta backdrop shows through most of both. Off: it shows nowhere, and the top rows are the same page
// ground, not a separate title bar.
export function checkSeeThrough(
    image,
    on,
    { area, left, top, width, height, band, side, buttons },
) {
    const sample = (x0, x1, y0, y1) => {
        const colors = [];

        for (let y = y0; y < y1; y += Math.max(1, (y1 - y0) / 12)) {
            for (let x = x0; x < x1; x += Math.max(1, (x1 - x0) / 24)) {
                if (x >= 0 && y >= 0 && x < image.width && y < image.height) {
                    colors.push(image.at(x, y));
                }
            }
        }

        return colors;
    };

    // A material blurs and lightens the magenta (macOS showed 228,211,234 through a light page); the themes'
    // opaque grounds are neutral or blue (about -2), so a small margin separates them.
    const share = (colors) => colors.filter((color) => magenta(color) > 8).length / colors.length;
    // The ground: by default the middle of the page; the caller can name a part with no solid panels.
    const body = sample(
        left + width * area[0],
        left + width * area[1],
        top + height * area[2],
        top + height * area[3],
    );
    const result = { on, body: { share: share(body), median: median(body) } };
    const failures = [];
    // The window itself must be on screen: the backdrop color alone, unmixed, means nothing of Pi Pocket covers it.
    const whole = sample(left, left + width, top, top + height);
    const pure = whole.filter((color) => color[0] > 245 && color[1] < 10 && color[2] > 245).length;

    result.backdropOnly = pure / whole.length;

    if (result.backdropOnly > 0.5) {
        failures.push(
            `the window is not on screen: ${Math.round(result.backdropOnly * 100)}% is the bare backdrop`,
        );
    }

    if (on ? result.body.share < 0.5 : result.body.share > 0.02) {
        failures.push(`magenta in ${Math.round(result.body.share * 100)}% of the page ground`);
    }

    if (band > 0) {
        const x0 = left + (side === "left" ? buttons : 0) + 16;
        const x1 = left + width - (side === "right" ? buttons : 0) - 16;
        const rows = sample(x0, x1, top + 3, top + band - 3);

        result.band = { share: share(rows), median: median(rows) };

        if (on && result.band.share < 0.5) {
            failures.push("the top rows are not see-through like the page");
        }

        if (!on) {
            const below = median(sample(x0, x1, top + band + 4, top + band + 24));
            const difference = Math.max(
                ...below.map((value, i) => Math.abs(value - result.band.median[i])),
            );

            result.band.below = below;

            if (result.band.share > 0.02 || difference > 24) {
                failures.push(`the top rows differ from the page just below them by ${difference}`);
            }
        }
    }

    result.ok = !failures.length;
    result.summary =
        `${on ? "see-through" : "opaque"}; magenta in ${Math.round(result.body.share * 100)}% of the ground` +
        (result.band ? `, ${Math.round(result.band.share * 100)}% of the top rows` : "") +
        (failures.length ? `. FAILED: ${failures.join("; ")}` : ". OK");

    return result;
}

async function verifyDownloads(exe, input, out, panelDriver) {
    const windows = process.platform === "win32";
    const exec = promisify(execFile);
    const state = await mkdtemp(join(process.env.RUNNER_TEMP, "window-downloads-"));
    const folder = join(homedir(), "Downloads");
    const fixture = await downloadFixture(process.pid);
    const environment = {
        ...process.env,
        PI_POCKET_DESKTOP_STATE: state,
        PI_POCKET_DIR: join(state, "data"),
    };
    const page = "Pi Pocket";
    const settings = "Desktop Settings — Pi Pocket";
    const keep = "Keep the original\n";
    const files = new Set();
    let app;
    let lastAction = "prepare the download fixture";
    let failureRecorded = false;

    const invoke = (program, ...args) =>
        exec(program, args.map(String), { timeout: 25_000, windowsHide: true });

    const gui = async (operation, title, ...args) => {
        if (!["expect-field", "expect-text", "find", "wait-closed"].includes(operation)) {
            const detail = ["press", "focus-field"].includes(operation) ? ": " + args[0] : "";

            lastAction = `${operation} in ${title}${detail}`;
        }

        const controlClick = windows && operation === "press";
        const command = () =>
            invoke(input, app, controlClick ? "press-ready" : operation, title, ...args);

        try {
            const result = await command();

            if (controlClick && result.stdout.trim()) {
                console.log(result.stdout.trim());
            }

            return result;
        } catch (error) {
            // Finder can briefly keep focus after Reveal. This error occurs before input is sent.
            if (windows || error.stderr?.trim() !== "The installed app is not in the foreground.") {
                throw error;
            }

            await sleep(500);

            return command();
        }
    };

    const press = (name) => gui("press", page, name);

    function panel(operation, ...args) {
        if (["key", "escape", "cancel-save"].includes(operation)) {
            lastAction = "use the macOS panel input: " + operation;
        }

        return invoke(panelDriver, app, operation, ...args);
    }

    const exists = (name) =>
        stat(name).then(
            () => true,
            (error) => (error.code === "ENOENT" ? false : Promise.reject(error)),
        );
    const read = (name) => readFile(name, "utf8");
    const filePath = (tag) => join(folder, fixture.filename(tag));

    async function until(label, ok) {
        for (let i = 0; i < 60; i += 1) {
            if (await ok()) {
                return;
            }

            await sleep(250);
        }

        throw new Error(`The installed app did not ${label}.`);
    }

    async function capture(name) {
        const image = join(out, name + ".png");

        if (windows) {
            await exec(
                "powershell.exe",
                [
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    `
                Add-Type -AssemblyName System.Drawing, System.Windows.Forms
                $rect = [System.Windows.Forms.SystemInformation]::VirtualScreen
                $bitmap = [System.Drawing.Bitmap]::new($rect.Width, $rect.Height)
                $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
                try {
                    $graphics.CopyFromScreen($rect.Location, [System.Drawing.Point]::Empty, $rect.Size)
                    $bitmap.Save($env:POCKET_WINDOW_EVIDENCE, [System.Drawing.Imaging.ImageFormat]::Png)
                } finally { $graphics.Dispose(); $bitmap.Dispose() }
            `,
                ],
                {
                    env: { ...process.env, POCKET_WINDOW_EVIDENCE: image },
                    timeout: 10_000,
                    windowsHide: true,
                },
            );
        } else {
            await invoke("/usr/sbin/screencapture", "-x", image);
        }
    }

    async function recordFailure(error) {
        if (failureRecorded) {
            return;
        }

        failureRecorded = true;
        const evidence = [
            error.stderr?.trim() || error.message,
            "Last UI action: " + lastAction,
            "Download requests observed: " + [...fixture.seen].join(", "),
        ];

        try {
            if (windows) {
                const { stdout } = await invoke(
                    input,
                    app || 0,
                    "window-state",
                    join(out, "d4-failure.png"),
                );

                evidence.push(stdout.trim());
            } else {
                await capture("d4-failure");
            }
        } catch (captureError) {
            evidence.push(
                captureError.stdout?.trim(),
                "Window failure evidence: " + (captureError.stderr?.trim() || captureError.message),
            );
        }

        const summary = evidence.filter(Boolean).join("\n") + "\n";

        console.error(summary.trim());
        await writeFile(join(out, "d4-failure.txt"), summary).catch(() => {});
    }

    async function direct(kind) {
        const existing = filePath(kind);
        const completed = existing.replace(/\.txt$/, " (2).txt");

        files.add(existing);
        files.add(completed);
        fixture.seen.delete(kind);
        await writeFile(existing, keep, { flag: "wx" });
        await press(`Session file ${kind}`);
        await until(`save and name the ${kind} session file`, () => exists(completed));
        assert(
            fixture.seen.has(kind),
            `The ${kind} server received the signed-in download request.`,
        );
        assert.equal(await read(existing), keep);
        assert.equal(await read(completed), fixture.contents);
        await sleep(1200); // Allow Explorer or Finder to paint after it selects the completed file.
        await capture(`d4-${kind}-reveal`);

        return completed;
    }

    async function dialog(label, tag, start = () => press(label)) {
        const before = windows ? null : (await panel("window-ids")).stdout.trim();

        await start();

        if (windows) {
            await gui("find", "Save As");
        } else {
            await until(`open a Save sheet for ${label}`, () =>
                panel("save-open", before).then(
                    () => true,
                    () => false,
                ),
            );
        }

        if (["ordinary", "preview", "signed-out", "stale"].includes(tag)) {
            await capture(`d4-${tag}-dialog`);
        }

        if (windows) {
            await gui("escape-window", "Save As");
            await gui("wait-closed", "Save As");
        } else {
            await panel("escape");
            const closed = () =>
                panel("save-closed", before).then(
                    () => true,
                    () => false,
                );

            if (!(await closed())) {
                await panel("cancel-save", before);
            }

            await until(`close the Save sheet for ${label}`, closed);
        }

        assert(!(await exists(filePath(tag))), `${label} did not write directly to Downloads.`);
    }

    async function connect(address, preview = false) {
        await gui("settings", page);
        await gui("press", settings, "Home");
        await gui("focus-field", settings, "Server address");
        await gui("selectAll", settings);
        await gui("type", settings, address);
        await gui("expect-field", settings, address);
        await gui("press", settings, preview ? "Check" : "Connect");

        if (preview) {
            await gui("press", settings, "Open webpage anyway");
            await gui("press", settings, "Continue");
        }
    }

    try {
        await mkdir(folder, { recursive: true });
        await writeFile(
            join(state, "desktop.json"),
            JSON.stringify({
                schemaVersion: 1,
                windowPreferencesVersion: 2,
                preferences: {
                    home: {
                        mode: "remote",
                        remoteAddress: fixture.current,
                        allowedOrigins: [fixture.alternate],
                        healthInterval: 0,
                    },
                    window: { titleBar: "seamless" },
                },
            }),
        );

        lastAction = "start the installed app on the download fixture";

        if (windows) {
            app = Number(
                (
                    await exec(input, ["launch", exe], { env: environment, timeout: 15_000 })
                ).stdout.trim(),
            );
        } else {
            const child = spawn(exe, { env: environment, stdio: ["ignore", "ignore", "inherit"] });

            await new Promise((resolve, reject) => {
                child.once("spawn", resolve);
                child.once("error", reject);
            });
            app = child.pid;
        }

        assert(Number.isSafeInteger(app) && app > 0, "the installed app started");
        await gui("expect-text", page, "Download fixture current");
        const completed = await direct("current");

        // The macOS lifecycle check needs an attachment authorized before the document changes.
        if (!windows) {
            const staged = async () =>
                (await readdir(folder)).filter((name) => name.startsWith(".pi-pocket-download-"));
            const olderStages = new Set(await staged());
            const reloaded = filePath("reload");

            files.add(reloaded);
            await press("File during reload");
            await until("select a destination for the slow attachment", async () =>
                (await staged()).some((name) => !olderStages.has(name)),
            );
            const loads = fixture.currentPageLoads();

            await panel("key", 15, "command"); // Cmd+R after the native driver activates Pi Pocket.
            await until(
                "reload the same page while the file is still downloading",
                () => fixture.currentPageLoads() > loads,
            );
            fixture.release("reload");
            await until("finish a download that was authorized before reload", () =>
                exists(reloaded),
            );
            assert.equal(await read(reloaded), fixture.slowContents);
        }

        await dialog("Ordinary file", "ordinary");
        await dialog("Lookalike file", "lookalike");
        await dialog("Redirected file", "redirected");
        await press("Choose upload file");
        await sleep(700); // Allow the OS picker to take focus before sending its filename shortcut.
        await gui("select-file", windows ? "Open" : page, completed);
        await until("upload the bytes selected in the system picker", () =>
            fixture.seen.has("upload"),
        );
        await press("Sign out fixture");
        await gui("expect-text", page, "Fixture signed out");
        await dialog("Session file current", "signed-out");
        assert(fixture.seen.has("signed-out"));
        assert.equal(await read(completed), fixture.contents);

        await connect(fixture.legacy);
        await gui("expect-text", page, "Download fixture legacy");

        if (windows) {
            // As for the preview below: the native notice moves the page down after it first paints.
            await gui("expect-text", page, "Sign in on this page to use Pi Pocket");
        }

        await direct("legacy");
        await press("Sign-in origin");
        await gui("expect-text", page, "Fixture sign-in origin");
        await dialog("Cross-origin file", "cross");
        assert(fixture.seen.has("cross"));
        await press("Return to legacy page");
        await gui("expect-text", page, "Download fixture legacy");

        if (windows) {
            await gui("expect-text", page, "Sign in on this page to use Pi Pocket");
        }

        await press("Wait for file");
        await until("start the old server's delayed request", () => fixture.seen.has("stale"));
        await connect(fixture.preview, true);
        await gui("expect-text", page, "Download fixture preview");

        if (windows) {
            fixture.release("stale");
            // The native notice moves the preview page down after it first paints. Wait before clicking its link.
            await gui("expect-text", page, "Sign in on this page to use Pi Pocket");
        } else {
            // WebKit presents the old request in a detached Save panel. Close it before starting the next one.
            await dialog("the file from the old connection", "stale", () =>
                fixture.release("stale"),
            );
        }

        await dialog("Session file preview", "preview");
        assert(fixture.seen.has("preview"));
        assert(
            !(await exists(filePath("stale"))),
            "A download from the replaced page did not write to Downloads.",
        );
        await writeFile(
            join(out, "d4-assertions.txt"),
            [
                "The current and verified legacy pages saved the exact authenticated route under the configured base path.",
                "The existing files and the completed files had their expected names and bytes. See the Reveal captures.",
                "The installed app showed Save dialogs for ordinary, lookalike, redirected, signed-out, cross-origin and preview downloads.",
                "The old page did not save after a server switch. The system Open picker uploaded the selected file's bytes.",
                ...(windows
                    ? []
                    : [
                          "An authorized macOS download finished after an ordinary reload.",
                          "A delayed response from the replaced server opened its own Save panel on macOS.",
                      ]),
            ].join("\n") + "\n",
        );
    } catch (error) {
        await recordFailure(error);

        throw error;
    } finally {
        try {
            fixture.close();
            await writeFile(
                join(out, "d4-requests.jsonl"),
                fixture.requests.map((request) => JSON.stringify(request) + "\n").join(""),
            );

            if (app) {
                lastAction = "request Pi Pocket to quit after the download test";
                await exec(exe, ["--quit"], { env: environment, timeout: 10_000 }).catch(() => {});
                await until("quit after the download test", () => {
                    try {
                        process.kill(app, 0);

                        return false;
                    } catch (error) {
                        if (error.code !== "ESRCH") {
                            throw error;
                        }

                        return true;
                    }
                });
            }

            await Promise.all([...files].map((name) => rm(name, { force: true })));
        } catch (error) {
            await recordFailure(error);

            throw error;
        }
    }
}

if (command === "theme" && ["dark", "light"].includes(mode)) {
    const source = readFileSync(`${file}.evidence-original`, "utf8");
    const marker = "(function () {";
    const appearance = { theme: mode === "light" ? "catppuccin-latte" : "tokyo-night" };

    if (!source.includes(marker)) {
        throw new Error("The installed Pi Pocket page has no early theme script");
    }

    writeFileSync(
        file,
        source.replace(
            marker,
            `${marker}
        localStorage.removeItem("pocket.themeCache");
        localStorage.setItem("pocket.appearance", ${JSON.stringify(JSON.stringify(appearance))});
        // Use the real Not now action on this disposable owner's setup prompt.
        const welcome = new MutationObserver(() => {
            const actions = document.querySelectorAll('[data-sheet="owner-setup"] button');
            const later = Array.from(actions).find((button) => button.textContent.trim() === "Not now");
            if (later && !later.disabled) {
                welcome.disconnect();
                later.click();
            }
        });
        welcome.observe(document.documentElement, { childList: true, subtree: true });`,
        ),
    );
} else if (command === "older-page") {
    // A server from before the window handshake (such as a release, or the live server a person connects to)
    // lays its page out under the window's buttons but never calls ready(). "on" removes the call from the
    // installed page; "off" restores it.
    const original = `${file}.evidence-original`;

    if (mode === "on") {
        const source = readFileSync(file, "utf8");
        const call = "window.__piPocketWindow?.ready(";

        if (!source.includes(call)) {
            throw new Error("The installed window-controls.js has no ready() call");
        }

        writeFileSync(original, source);
        writeFileSync(file, source.replace(call, "void ("));
    } else {
        writeFileSync(file, readFileSync(original, "utf8"));
        unlinkSync(original);
    }
} else if (command === "wallpaper") {
    // Color shapes with distinct edges make a native blur visible both inside and outside the window.
    const width = 1600;
    const height = 1000;
    const bmp = Buffer.alloc(54 + width * height * 3);

    bmp.write("BM");
    bmp.writeUInt32LE(bmp.length, 2);
    bmp.writeUInt32LE(54, 10);
    bmp.writeUInt32LE(40, 14);
    bmp.writeInt32LE(width, 18);
    bmp.writeInt32LE(height, 22);
    bmp.writeUInt16LE(1, 26);
    bmp.writeUInt16LE(24, 28);
    const colors = [
        [24, 63, 135],
        [21, 159, 172],
        [108, 62, 187],
        [238, 100, 117],
        [251, 185, 82],
        [33, 191, 154],
    ];

    for (let y = height - 1, i = 54; y >= 0; y--) {
        for (let x = 0; x < width; x++, i += 3) {
            const wave = x + 260 * Math.sin(y / 240) - y * 0.4;
            const stripe = Math.floor(wave / 330) % colors.length;
            const [r, g, b] = colors[(stripe + colors.length) % colors.length];
            const shade = 0.86 + 0.14 * Math.cos((x + y) / 310);

            bmp[i] = b * shade;
            bmp[i + 1] = g * shade;
            bmp[i + 2] = r * shade;
        }
    }

    writeFileSync(file, bmp);
} else if (command === "solid") {
    // One bright color that no theme uses: wherever it shows inside the window, the window is see-through.
    const [r, g, b] = [mode, ...rest].map(Number);
    const width = 64;
    const height = 64;
    const bmp = Buffer.alloc(54 + width * height * 3);

    bmp.write("BM");
    bmp.writeUInt32LE(bmp.length, 2);
    bmp.writeUInt32LE(54, 10);
    bmp.writeUInt32LE(40, 14);
    bmp.writeInt32LE(width, 18);
    bmp.writeInt32LE(height, 22);
    bmp.writeUInt16LE(1, 26);
    bmp.writeUInt16LE(24, 28);

    for (let i = 54; i < bmp.length; i += 3) {
        bmp[i] = b;
        bmp[i + 1] = g;
        bmp[i + 2] = r;
    }

    writeFileSync(file, bmp);
} else if (command === "see-through") {
    // see-through <capture.png> <on|off> <left> <top> <width> <height> <band> <buttons side> <buttons width> <name>
    // [ground area as x0,x1,y0,y1 fractions of the window]
    // The capture is of the screen, with a magenta backdrop behind the window. Coordinates are capture pixels.
    const [left, top, width, height, band, side, buttons, name, area = "0.1,0.9,0.4,0.85"] = rest;
    const result = checkSeeThrough(readPng(file), mode === "on", {
        area: area.split(",").map(Number),
        left: Number(left),
        top: Number(top),
        width: Number(width),
        height: Number(height),
        band: Number(band),
        side,
        buttons: Number(buttons),
    });

    console.log(`${name}: ${result.summary}`);
    writeFileSync(`${file}.json`, JSON.stringify({ name, ...result }, null, 4) + "\n");

    if (!result.ok) {
        process.exitCode = 1;
    }
} else if (command === "downloads") {
    await verifyDownloads(file, mode, ...rest);
} else if (command === "alternate-origin") {
    async function listen(serve) {
        const server = createServer(serve);

        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

        return `http://127.0.0.1:${server.address().port}`;
    }

    // Simulate a verified server sending the app to a permitted sign-in origin. There is no sign-in,
    // and this page leaves the background clear so the native opaque fallback has to paint it.
    const signIn = await listen((request, response) => {
        if (request.url === "/displayed") {
            writeFileSync(`${file}.displayed`, "The alternate-origin page loaded in WebView2.\n");
            response.writeHead(204).end();
        } else {
            response.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html>
                <title>Fixture sign-in</title><h1>Fixture sign-in</h1><p>No credentials needed.</p>
                <script>fetch('/displayed')</script>`);
        }
    });
    const remoteAddress = await listen((request, response) => {
        if (request.url === "/api/pocket/info") {
            response.writeHead(200, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ name: "pi-pocket", bridge: 1 }));
        } else {
            response.writeHead(302, { Location: signIn }).end();
        }
    });

    writeFileSync(file, JSON.stringify({ remoteAddress, allowedOrigins: [signIn] }));
} else {
    throw new Error(
        "Use wallpaper <file>, theme <index.html> <dark|light>, downloads <app> <input> <out> [panel driver], or alternate-origin <file>",
    );
}
