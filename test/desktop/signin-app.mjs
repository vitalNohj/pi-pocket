// Installed-app acceptance for the sign-in preview. Every server is a disposable loopback fixture.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { previewGateway } from "./signin-fixture.mjs";

const exec = promisify(execFile);
const windows = process.platform === "win32";
const [exe, input, out] = process.argv.slice(2).map((arg) => resolve(arg));
const state = await mkdtemp(join(tmpdir(), "pocket-signin-"));
const settingsTitle = "Desktop Settings — Pi Pocket";
const pageTitle = "Pi Pocket";
const previewNotice = "Sign in here, or use your browser.";
const env = {
    ...process.env,
    PI_POCKET_DESKTOP_STATE: state,
    PI_POCKET_DIR: join(state, "data"),
};
let pid;
let gateway;
let lastStep = "start";

async function untrustedCertificate() {
    // A throwaway self-signed certificate that no system store trusts.
    const candidates = [
        process.env.OPENSSL,
        windows ? join(process.env.ProgramFiles ?? "", "Git", "usr", "bin", "openssl.exe") : null,
        windows
            ? join(process.env.ProgramFiles ?? "", "Git", "mingw64", "bin", "openssl.exe")
            : null,
        windows ? null : "/usr/bin/openssl",
    ].filter((file) => file && existsSync(file));

    assert(candidates.length > 0, "OpenSSL creates the untrusted fixture certificate");
    const folder = await mkdtemp(join(tmpdir(), "pocket-signin-tls-"));
    const config = join(folder, "openssl.cnf");

    await writeFile(config, "[req]\ndistinguished_name = dn\n[dn]\n");
    await exec(candidates[0], [
        ...["req", "-config", config, "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
        ...["-subj", "/CN=127.0.0.1", "-keyout", join(folder, "key.pem")],
        ...["-out", join(folder, "cert.pem")],
    ]);

    return {
        key: await readFile(join(folder, "key.pem")),
        cert: await readFile(join(folder, "cert.pem")),
    };
}

async function until(description, seen, ms = 25_000) {
    const end = Date.now() + ms;

    while (Date.now() < end) {
        if (await seen()) {
            return;
        }

        await delay(200);
    }

    throw new Error(`Timed out: ${description}`);
}

function gui(operation, title, ...args) {
    if (!["expect-text", "expect-prefix", "expect-field", "find", "shot"].includes(operation)) {
        lastStep = `${operation} in ${title}${args.length ? ": " + args[0] : ""}`;
    }

    return exec(input, [String(pid), operation, title, ...args.map(String)], { timeout: 30_000 });
}

// Web content needs a real pointer click on Windows; the macOS driver presses its AX element.
const pressWeb = (title, label) => gui(windows ? "press-ready" : "press", title, label);
const pressPage = (label) => pressWeb(pageTitle, label);

async function shot(title, name) {
    const file = join(out, `${name}.png`);

    await gui("shot", title, file);
    assert((await stat(file)).size > 4000, `${name} contains a screenshot of the installed app`);
}

async function start() {
    if (windows) {
        return Number((await exec(input, ["launch", exe], { env, timeout: 15_000 })).stdout.trim());
    }

    const child = spawn(exe, { env, stdio: "ignore" });

    await new Promise((done, reject) => {
        child.once("spawn", done);
        child.once("error", reject);
    });

    return child.pid;
}

function exited() {
    try {
        process.kill(pid, 0);

        return false;
    } catch (error) {
        if (error.code !== "ESRCH") {
            throw error;
        }

        return true;
    }
}

// The page has no desktop bridge until the in-view identity check passes.
async function stillPreview(description) {
    await delay(7000); // More than one in-view check interval.
    await gui("expect-text", pageTitle, previewNotice);
    assert(gateway.neverTrusted(), `${description}: no page received desktop actions`);
}

// The Reload shortcut returns to the confirmed entry, which sends the person back to sign in.
async function backToSignIn() {
    await gui("reload", pageTitle);
    await gui("expect-text", pageTitle, "Fixture sign-in");
}

try {
    await mkdir(out, { recursive: true });
    gateway = await previewGateway({ untrustedTls: await untrustedCertificate() });
    await writeFile(
        join(state, "desktop.json"),
        JSON.stringify({
            schemaVersion: 1,
            windowPreferencesVersion: 1,
            preferences: {
                home: {
                    allowedOrigins: [gateway.provider, gateway.tlsOrigin],
                    healthInterval: 0,
                },
                window: { showMenuBar: true },
            },
        }),
    );
    pid = await start();
    assert(Number.isSafeInteger(pid) && pid > 0);
    await gui("expect-text", settingsTitle, "Another server");

    // Home: Check finds only a webpage. Connect stays closed until the person opens it anyway.
    // Find Settings controls by their names, not by where the layout puts them.
    await gui("press", settingsTitle, "Home");
    await gui("press", settingsTitle, "Another server");

    if (windows) {
        // Focus and paste in the same driver call. Its read-back targets the named editor.
        await gui("paste", settingsTitle, gateway.address, "Server address");
        await gui("expect-field", settingsTitle, gateway.address, "Server address");
    } else {
        await gui("focus-field", settingsTitle, "Server address");
        await gui("selectAll", settingsTitle);
        await gui("type", settingsTitle, gateway.address);
        await gui("expect-field", settingsTitle, gateway.address);
    }

    await gui("press", settingsTitle, "Check");
    await gui("expect-text", settingsTitle, "Open webpage anyway");
    await shot(settingsTitle, "b4-check-preview");
    await pressWeb(settingsTitle, "Open webpage anyway");
    await pressWeb(settingsTitle, "Continue");
    await gui("expect-text", pageTitle, "Fixture sign-in");
    await gui("expect-text", pageTitle, previewNotice);
    await gui("expect-text", pageTitle, "Open in browser");
    await until("the sign-in page loaded without a desktop bridge", () =>
        gateway.seen("provider-plain"),
    );
    await shot(pageTitle, "b4-preview-sign-in");
    console.log("Check found a webpage. The explicit preview opened the allowed sign-in page.");

    // A provider that needs its own window gets a way out, not a hidden or unbridged popup.
    await pressPage("Open sign-in popup");
    await gui(
        "expect-text",
        pageTitle,
        "This sign-in page needs a separate window. Use your browser.",
    );
    await shot(pageTitle, "b4-popup-refused");
    await backToSignIn();

    // A script's window.open() from a sign-in button gets the same way out.
    await pressPage("Open sign-in window");
    await gui(
        "expect-text",
        pageTitle,
        "This sign-in page needs a separate window. Use your browser.",
    );
    await shot(pageTitle, "b4-script-popup-refused");
    await backToSignIn();

    // A popup that a page opens by itself, with no click, is blocked quietly. It must not
    // take the page's way out or stop the identity check.
    await pressPage("Open a page that tries a popup");
    await gui("expect-text", pageTitle, "Fixture sign-in");
    await delay(1000);
    await gui("expect-text", pageTitle, previewNotice);
    await backToSignIn();

    // A redirect to an origin that is not allowed stops in place.
    await pressPage("Follow denied redirect");
    await gui(
        "expect-text",
        pageTitle,
        "This sign-in address is not allowed. Review allowed origins under Server.",
    );
    await shot(pageTitle, "b4-denied-redirect");
    // WebView2 can send the redirected request before it reports the redirect. What matters is
    // that the denied origin's page never shows and never receives desktop actions.
    await gui("expect-text", pageTitle, "Fixture sign-in");
    assert(gateway.neverTrusted(), "the denied origin got no desktop actions");
    await backToSignIn();

    // An allowed origin with an untrusted certificate never loads.
    await pressPage("Open untrusted TLS fixture");
    await gui("expect-text", pageTitle, "This computer does not trust this page's certificate.");
    assert.equal(gateway.tlsPages(), 0, "strict TLS refused the untrusted certificate");
    await shot(pageTitle, "b4-untrusted-certificate");
    await backToSignIn();

    // A provider that blocks embedded sign-in still leaves Desktop Settings and Back.
    await pressPage("Block embedded sign-in");
    await gui("expect-text", pageTitle, "The fixture blocks embedded sign-in");
    await shot(pageTitle, "b4-provider-blocked");
    await gui("press", pageTitle, "Desktop Settings…");
    await gui("expect-prefix", settingsTitle, "Sign-in webpage · Another server");
    await shot(settingsTitle, "b4-settings-during-preview");
    await pressWeb(settingsTitle, "Back to Pi Pocket"); // Its accessible name; the arrow is an icon.
    await gui("expect-text", pageTitle, previewNotice);
    await backToSignIn();
    console.log(
        "A link popup, a script popup, a denied redirect, an untrusted certificate and a blocked provider got a visible way out.",
    );

    // Sign in. The provider's page, with a gateway frame that has the cookie, is not Pi Pocket.
    await pressPage("Sign in to fixture");
    await gui("expect-text", pageTitle, "Fixture provider signed in");
    await until("the gateway frame used the shared cookie", () => gateway.seen("frame-cookie"));
    await stillPreview("a foreign top origin and a gateway frame");

    // An identity route that redirects to the provider does not count, even with its cookie.
    gateway.setPhase("other-origin");
    await pressPage("Continue to test Pi Pocket");
    await gui("expect-text", pageTitle, "Cookie-gated Pi Pocket fixture");
    await until("the in-view check reached the identity route", () =>
        gateway.seen("identity-redirect"),
    );
    await stillPreview("an identity redirect to another origin");
    assert.equal(gateway.foreignIdentity(), 0, "the check never followed the redirect");

    // A reply that arrives after the page left is stale.
    gateway.setPhase("stale");
    gateway.forget("provider-waiting");
    await gui("reload", pageTitle);
    await until("the in-view check is waiting for identity", () => gateway.held());
    await until("the page left before the identity reply", () => gateway.seen("provider-waiting"));
    gateway.release();
    await gui("expect-text", pageTitle, "Fixture provider signed in");
    await stillPreview("a stale identity reply");
    console.log(
        "A foreign origin, a frame, a redirected identity and a stale reply stayed a preview.",
    );

    // A service worker of the gateway's page that answers the identity route is not Pi Pocket.
    // The check asks the network, where the gateway says no.
    gateway.setPhase("worker");
    await pressPage("Continue to test Pi Pocket");
    await gui("expect-text", pageTitle, "Cookie-gated Pi Pocket fixture");
    await until("the gateway page registered its service worker", () =>
        ["worker-controlled", "worker-unsupported", "worker-failed"].some(gateway.seen),
    );
    const workerControlled = gateway.seen("worker-controlled");

    assert(workerControlled || !windows, "WebView2 runs the gateway page's service worker");
    gateway.forget("worker-network-check");
    await until("the in-view check asked the network", () => gateway.seen("worker-network-check"));
    await stillPreview("an identity answer from a service worker");
    assert(!gateway.seen("worker-answered"), "the identity check never reached the worker");
    console.log(
        workerControlled
            ? "A service worker that answered for Pi Pocket stayed a preview: the check asked the network."
            : "This web view runs no service worker here; the check still asked the network.",
    );

    // The intended top-level document with the browser's cookie is Pi Pocket.
    gateway.setPhase("normal");
    gateway.forget("top-cookie");
    await gui("reload", pageTitle); // Back to the confirmed entry: the gateway page.
    await until("the in-view check used the browser cookie", () => gateway.seen("top-cookie"));
    await gui("expect-text", pageTitle, "Desktop actions enabled");
    // The gateway renewed its session in the identity reply and refuses the old cookie.
    assert(gateway.renewed() > 0, "the identity reply renewed the gateway session");
    assert(gateway.seen("top-host"), "the promoted page received the desktop bridge");
    assert(!gateway.seen("provider-host"), "the sign-in provider never received the bridge");
    assert(!gateway.seen("frame-host"), "a frame never received the bridge");
    await shot(pageTitle, "b4-promoted");
    await gui("settings", pageTitle);
    await gui("expect-prefix", settingsTitle, "Connected · Another server");
    await shot(settingsTitle, "b4-settings-connected");
    const saved = JSON.parse(await readFile(join(state, "desktop.json"), "utf8"));

    assert.equal(saved.preferences.home.mode, "remote");
    assert.equal(saved.preferences.home.remoteAddress, gateway.address);
    console.log(
        "The signed-in page passed the in-view identity check and reopened with desktop actions and its sign-in.",
    );
} catch (error) {
    console.error(`Last UI step: ${lastStep}`);

    if (pid && !exited()) {
        await shot(pageTitle, "b4-failure").catch(() => {});
        await shot(settingsTitle, "b4-failure-settings").catch(() => {});
    }

    throw error;
} finally {
    if (pid && !exited()) {
        await exec(exe, ["--quit"], { env, timeout: 15_000 }).catch(() => {});
        await until("app cleanup", exited, 10_000).catch(() => process.kill(pid));
    }

    await gateway?.close();
}
