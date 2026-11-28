import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "/home/nohj/gunz-ci/live/node_modules/playwright-core/index.mjs";
import { serve } from "./serve.mjs";
import { stubMedia } from "./stub-media.js";

const shots = new URL("./screenshots/", import.meta.url);
await mkdir(shots, { recursive: true });
// Chromium needs a short path for its Unix socket. Keep the temp folder in the prototype root.
const temp = await mkdtemp(fileURLToPath(new URL("../.c-", import.meta.url)));
process.env.TMPDIR = temp;
const preview = await serve();
let browser;

async function fit(page) {
    const errors = await page.evaluate(() => {
        const issues = [];
        for (const box of document.querySelectorAll(".vcp-call, .vcp-settings, .vcp-sheet-body, .vcp-tabs, #chat")) {
            if (box.clientWidth && box.scrollWidth > box.clientWidth + 1) issues.push(`${box.className}: horizontal overflow`);
        }
        for (const target of document.querySelectorAll(".vcp-call :is(button, summary), .vcp-settings :is(button, select, input)")) {
            const { width, height } = target.getBoundingClientRect();
            if (width && height && (width < 44 || height < 44)) {
                issues.push(`${target.getAttribute("aria-label") || target.textContent.trim()}: ${width}×${height}`);
            }
        }
        return issues;
    });
    assert.deepEqual(errors, []);
}

async function viewChecks(page, size) {
    const dialog = page.getByRole("dialog", { name: "Voice calls", exact: true });
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    const phase = page.locator("#phase");
    const shot = (name) => size === "360x844" ? null : page.screenshot({
        path: fileURLToPath(new URL(`${name}-${size}.png`, shots)), animations: "disabled",
    });

    await page.goto(preview.url);
    await phase.waitFor();
    await page.evaluate(async () => { await document.fonts.ready; });
    assert.equal(await phase.textContent(), "Ready to call");
    // Before a call with no conversation, the orb is at full size (look.css: 200px; 120px once a conversation shows).
    assert.equal(await page.locator("#orb").evaluate((elem) => getComputedStyle(elem).width), "200px");
    assert.equal(await page.locator("#diagnostics").evaluate((elem) => elem.open), false);
    await fit(page);
    await shot("panel");

    await page.getByRole("button", { name: "Voice call settings", exact: true }).click();
    await dialog.waitFor();
    await dialog.getByLabel("Talker model", { exact: true }).locator("option").nth(2).waitFor({ state: "attached" });
    // Every engine has its own sample now, also outside a call: the button is ready to use.
    assert.equal(await dialog.getByRole("button", { name: "Play sample" }).isDisabled(), false);
    const where = (name) => dialog.getByRole("radiogroup", { name: "Where speech runs" }).getByRole("radio", { name: new RegExp(`^${name}\\b`) });
    assert.equal(await where("This browser").isChecked(), true);
    await where("Monolith").waitFor();
    for (const name of ["Auto", "Pi Pocket server", "Macbook", "Monolith", "Cloud"]) assert.equal(await where(name).isDisabled(), true);
    await fit(page);
    await shot("settings");

    await dialog.getByRole("button", { name: /^Advanced/ }).click();
    await dialog.getByRole("heading", { name: "Advanced" }).waitFor();
    await fit(page);
    await shot("advanced");
    // Hosts and API keys wait for the speech host: nothing in them works yet.
    for (const name of ["Hosts", "API keys"]) {
        await dialog.getByRole("tab", { name, exact: true }).click();
        const tab = dialog.getByRole("tabpanel", { name, exact: true });
        await tab.getByText("Coming with the speech host.").waitFor();
        assert.equal(await tab.locator("button:enabled, input:enabled, select:enabled").count(), 0);
        await fit(page);
    }
    // Models lists this browser's cached models, each with Remove (none in the test browser).
    await dialog.getByRole("tab", { name: "Models", exact: true }).click();
    const modelsTab = dialog.getByRole("tabpanel", { name: "Models", exact: true });
    await modelsTab.getByText("Models download when you first use them.", { exact: false }).waitFor();
    await fit(page);
    const timings = dialog.getByRole("tab", { name: "Timings" });
    await timings.click();
    await timings.press("ArrowRight");
    assert.equal(await dialog.getByRole("tab", { name: "Parts" }).getAttribute("aria-selected"), "true");
    await page.keyboard.press("Escape");
    await dialog.getByRole("heading", { name: "Voice calls" }).waitFor();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();

    await page.locator("#engines").click();
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Back", exact: true }).click();
    await menu.click();
    await page.getByRole("button", { name: /^Voice calls This browser/ }).click();
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
}

async function callChecks(page) {
    const dialog = page.getByRole("dialog", { name: "Voice calls", exact: true });
    const phase = page.locator("#phase");
    const waitPhase = async (label) => await phase.getByText(label, { exact: true }).waitFor();
    const open = () => page.locator("#engines").click();
    const close = () => dialog.getByRole("button", { name: "Close", exact: true }).click();
    const tab = (name) => dialog.getByRole("tab", { name, exact: true }).click();
    const toggle = (name) => dialog.getByRole("switch", { name, exact: true }).click();
    const pick = (name, value) => dialog.getByLabel(name, { exact: true }).selectOption(value);
    const slide = (name, value) => dialog.getByRole("slider", { name, exact: true }).evaluate((elem, n) => {
        elem.value = n;
        elem.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
    const read = (func) => page.evaluate(func);
    const media = (body) => page.evaluate(body);
    const start = () => page.getByRole("button", { name: "Start call", exact: true }).click();
    const end = () => page.locator("#end").click();
    const ready = async () => {
        await waitPhase("Loading models · 120 / 380 MB");
        await media(() => voiceMediaStub.finishLoad());
        await waitPhase("Listening");
    };

    await open();
    await pick("Talker model", "grok-4-7-build-fast");
    await pick("Check in when it is quiet", "0");
    await dialog.getByRole("radio", { name: "Answer fast" }).check();
    await dialog.getByRole("button", { name: /^Advanced/ }).click();
    await slide("Speech starts after", 256);
    await slide("Speech stops after", 224);
    await slide("Done when sure above", 0.75);
    await pick("Speech to text", "moonshine-tiny");
    await pick("Speech to text device", "wasm");
    await pick("First phrase cut", "sentence");
    await pick("Longest answer", "600");
    await pick("Turns of history it reads", "40");
    await toggle("Start early");
    await tab("Timings");
    await toggle("Show timings in the call");
    await toggle("Save turn timings");
    await close();
    await page.waitForFunction(() => voiceHarness.saved.fallbackMs === 1500);
    assert.equal(await page.locator("#diagnostics").evaluate((el) => el.open), true);
    await start();
    await ready();
    assert.match(await page.locator("#engineText").textContent(), /WASM \+ WebGPU · Moonshine tiny/);
    assert.deepEqual(await read(() => voiceMediaStub.workers.vad.sent.find((m) => m.type === "settings").settings), {
        smartTurn: true, threshold: 0.6, startFrames: 8, stopFrames: 7, turnProbability: 0.75, fallbackMs: 1500, silenceMs: 800,
    });
    assert.equal(await read(() => voiceMediaStub.workers.stt.load.model), "onnx-community/moonshine-tiny-ONNX");
    // The orb draws in WebGL (a canvas), or a CSS sphere where WebGL is missing; the panel carries its phase.
    assert.equal(await page.locator("#orb").evaluate((el) => el.children.length > 0), true);
    assert.equal(await page.locator(".vcp-call").getAttribute("data-phase"), "listening");

    const mute = page.getByRole("button", { name: "Mute", exact: true });
    await mute.click();
    await waitPhase("Muted");
    assert.equal(await mute.getAttribute("aria-pressed"), "true");
    await media(() => voiceMediaStub.workers.vad.emit({ type: "speech-start", inputEpoch: 0 }));
    assert.equal(await phase.textContent(), "Muted");
    await mute.click();
    await waitPhase("Listening");
    assert.deepEqual(await read(() => voiceMediaStub.gates.map((gate) => gate.muted)), [true, false]);

    await open();
    await pick("Voice", "bf_emma");
    await slide("Speed", 1.25);
    await pick("Talker model", "gpt-6-luna");
    await toggle("Talking over Pi stops it");
    await dialog.getByRole("button", { name: "Play sample" }).click();
    assert.equal(await read(() => voiceMediaStub.played), 1);
    const sample = await read(() => voiceMediaStub.workers.tts.sent.at(-1));
    assert.deepEqual([sample.voice, sample.speed], ["bf_emma", 1.25]);
    await close();

    await media(() => {
        voiceMediaStub.workers.vad.emit({ type: "speech-start", inputEpoch: 2 });
        voiceMediaStub.workers.vad.emit({ type: "level", inputEpoch: 2, level: 0.12, p: 0.8 });
    });
    await waitPhase("You're talking");
    assert.equal(await page.locator(".vcp-call").getAttribute("data-phase"), "user");
    await media(() => {
        const at = performance.timeOrigin + performance.now();
        voiceMediaStub.workers.vad.emit({ type: "vad-stop", inputEpoch: 2, audio: new Float32Array(16000), at, speechEndAt: at - 200 });
    });
    assert.equal(await read(() => voiceMediaStub.workers.stt.sent.filter((m) => m.type === "transcribe").length), 0);
    await media(() => {
        const at = performance.timeOrigin + performance.now();
        voiceMediaStub.workers.vad.emit({ type: "turn-end", inputEpoch: 2, reason: "fallback", audio: new Float32Array(16000), at, speechEndAt: at - 200 });
    });
    await waitPhase("Speaking");
    await page.locator("#chat .assistant").getByText("I am here. What should we work on?").waitFor();
    assert.deepEqual(await read(() => voiceHarness.turns.map(({ model, max_tokens }) => [model, max_tokens])), [["grok-4-7-build-fast", 600]]);
    await page.locator("#summary").getByText(/This turn:/).waitFor();
    assert.equal(await read(() => voiceHarness.reports.length), 0);
    const cancels = await read(() => voiceMediaStub.workers.tts.sent.filter((msg) => msg.type === "cancel").length);
    await media(() => voiceMediaStub.workers.vad.emit({ type: "speech-start", inputEpoch: 2 }));
    assert.equal(await read(() => voiceMediaStub.workers.tts.sent.filter((msg) => msg.type === "cancel").length), cancels);
    await end();
    await waitPhase("Ready to call");
    assert.deepEqual(await read(() => [voiceMediaStub.stopped, voiceMediaStub.closed, voiceMediaStub.terminated]), [1, 1, 3]);
    assert.match(await page.locator("#engineText").textContent(), /gpt-6-luna/);

    // End while permission is pending, then accept permission. The late track must still stop.
    await media(() => { voiceMediaStub.holdMic = true; });
    await start();
    await page.waitForFunction(() => Boolean(voiceMediaStub.grantMic));
    await end();
    await media(() => { voiceMediaStub.holdMic = false; voiceMediaStub.grantMic(); });
    await page.waitForFunction(() => voiceMediaStub.stopped === 2);
    assert.equal(await read(() => voiceMediaStub.terminated), 3);

    await open();
    assert.equal(await dialog.getByRole("button", { name: "Play sample" }).isDisabled(), false);
    await dialog.getByRole("button", { name: /^Advanced/ }).click();
    await dialog.getByRole("button", { name: "Reset to defaults", exact: true }).click();
    await dialog.getByRole("button", { name: "Back to Voice calls" }).click();
    assert.equal(await dialog.getByRole("radio", { name: "Balanced" }).isChecked(), true);
    await close();
    await page.waitForFunction(() => voiceHarness.saved.fallbackMs === 3000);
    await start();
    await ready();
    assert.equal(await read(() => voiceHarness.reports.filter((r) => r.kind === "load").length > 0), true);
    // Closing the panel keeps the call (the bubble shows it); opening it again shows the same call; End ends it.
    await page.locator("#panel-toggle").click();
    await page.waitForTimeout(300);
    assert.deepEqual(await read(() => [voiceMediaStub.terminated, voiceMediaStub.stopped]), [3, 2]);
    await page.locator("#panel-toggle").click();
    await waitPhase("Listening");
    await end();
    await page.waitForFunction(() => voiceMediaStub.terminated === 6);
    assert.deepEqual(await read(() => [voiceMediaStub.stopped, voiceMediaStub.closed]), [3, 3]);
}

try {
    browser = await chromium.launch({
        executablePath: "/home/nohj/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome",
        chromiumSandbox: true,
        args: ["--disable-gpu", "--renderer-process-limit=2", "--num-raster-threads=2"],
        env: { ...process.env, XDG_CACHE_HOME: temp, XDG_CONFIG_HOME: temp },
    });
    for (const [width, height] of [[390, 844], [1280, 800], [360, 844]]) {
        const size = `${width}x${height}`;
        const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
        page.setDefaultTimeout(4000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.addInitScript(stubMedia);
        await viewChecks(page, size);
        if (width === 390) await callChecks(page);
        assert.deepEqual(errors, []);
        await page.close();
        console.log(`${size}: panel, settings, and Advanced checks passed`);
    }
} finally {
    await browser?.close();
    preview.stop();
    await rm(temp, { recursive: true, force: true });
}
