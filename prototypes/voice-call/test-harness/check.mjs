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
        // The section index scrolls sideways on a phone on purpose; nothing else may.
        for (const box of document.querySelectorAll(".vcp-call, .vcp-settings, .vcp-sheet-body, .vcp-picker-list, #chat")) {
            if (box.clientWidth && box.scrollWidth > box.clientWidth + 1) issues.push(`${box.className}: horizontal overflow`);
        }
        for (const target of document.querySelectorAll(".vcp-call :is(button, summary), .vcp-settings :is(button, select, input, a)")) {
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
    // The four views are a real tablist: arrow keys move, each tab shows its own panel, and the choice stays for the tab.
    const views = page.getByRole("tablist", { name: "Call views" });
    const talkTab = views.getByRole("tab", { name: "Talk" });
    assert.equal(await talkTab.getAttribute("aria-selected"), "true");
    await talkTab.focus();
    await talkTab.press("ArrowRight");
    assert.equal(await views.getByRole("tab", { name: "Transcript" }).getAttribute("aria-selected"), "true");
    assert.equal(await page.getByRole("tabpanel", { name: "Transcript" }).isVisible(), true);
    assert.equal(await page.locator("#phase").isVisible(), false);
    for (const name of ["Work", "Timings"]) {
        await views.getByRole("tab", { name }).click();
        await page.getByRole("tabpanel", { name }).waitFor();
        await fit(page);
    }
    await page.keyboard.press("ArrowRight");
    assert.equal(await talkTab.getAttribute("aria-selected"), "true");
    await views.getByRole("tab", { name: "Work" }).click();
    await page.reload();
    await phase.waitFor({ state: "attached" });
    assert.equal(await views.getByRole("tab", { name: "Work" }).getAttribute("aria-selected"), "true");
    await talkTab.click();
    await phase.waitFor();

    await page.getByRole("button", { name: "Voice call settings", exact: true }).click();
    await dialog.waitFor();
    await dialog.getByLabel("Talker model", { exact: true }).locator("option").nth(2).waitFor({ state: "attached" });
    // Every engine has its own sample now, also outside a call: the button is ready to use.
    assert.equal(await dialog.getByRole("button", { name: "Play sample" }).isDisabled(), false);
    const where = (name) => dialog.getByRole("radiogroup", { name: "Where speech runs" }).getByRole("radio", { name: new RegExp(`^${name}\\b`) });
    assert.equal(await where("This browser").isChecked(), true);
    await where("Monolith").waitFor();
    for (const name of ["Auto", "Pi Pocket server", "Macbook", "Monolith", "Cloud"]) assert.equal(await where(name).isDisabled(), true);
    // One page with an index of its sections. The first one is marked at the start.
    const index = dialog.getByRole("navigation", { name: "Sections" });
    const link = (name) => index.getByRole("link", { name, exact: true });
    for (const name of ["Listening", "Voice", "Talker", "Task handling", "Where speech runs", "Hosts", "Models", "API keys", "Timings"]) {
        await link(name).waitFor();
        await dialog.getByRole("region", { name, exact: true }).waitFor();
    }
    assert.equal(await link("Listening").getAttribute("aria-current"), "location");
    await fit(page);
    await shot("settings");

    // Each part's advanced settings fold open in place, under "More for <part>".
    for (const name of ["More for listening", "More for the voice", "More for the talker"]) {
        const more = dialog.getByRole("button", { name: new RegExp(`^${name}`) });
        assert.equal(await more.getAttribute("aria-expanded"), "false");
        await more.click();
        assert.equal(await more.getAttribute("aria-expanded"), "true");
    }
    for (const name of ["Speech threshold", "Speech starts after", "Done when sure above", "Silence timer"]) {
        await dialog.getByRole("slider", { name, exact: true }).waitFor();
    }
    for (const name of ["Speech to text device", "Voice device", "First phrase cut", "Longest answer", "Turns of history it reads"]) {
        await dialog.getByRole("combobox", { name, exact: true }).waitFor();
    }
    // A note shows behind its "i" button; Escape closes it and keeps the sheet open.
    const about = dialog.getByRole("button", { name: "About Thinking", exact: true });
    await about.click();
    assert.equal(await about.getAttribute("aria-expanded"), "true");
    await dialog.getByText("The fast model that speaks for the session.", { exact: false }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await about.getAttribute("aria-expanded"), "false");
    await dialog.getByRole("heading", { name: "Voice calls" }).waitFor();
    await fit(page);
    await shot("advanced");

    // Setup: Hosts and API keys wait for the speech host: nothing in them works yet. A tap in the index goes there.
    const inView = (name) => dialog.getByRole("region", { name, exact: true }).evaluate((section) => {
        const box = section.closest(".vcp-sheet-body").getBoundingClientRect();
        const top = section.getBoundingClientRect().top;
        return top >= box.top - 1 && top < box.bottom;
    });
    for (const name of ["Hosts", "API keys"]) {
        await link(name).click();
        assert.equal(await link(name).getAttribute("aria-current"), "location");
        assert.equal(await inView(name), true);
        const part = dialog.getByRole("region", { name, exact: true });
        await part.getByText("Coming with the speech host.").waitFor();
        assert.equal(await part.locator("button:enabled, input:enabled, select:enabled").count(), 0);
        await fit(page);
    }
    // Models lists this browser's cached models, each with Remove (none in the test browser).
    await link("Models").click();
    await dialog.getByRole("region", { name: "Models", exact: true })
        .getByText("Models download when you first use them.", { exact: false }).waitFor();
    await link("Timings").click();
    assert.equal(await link("Timings").getAttribute("aria-current"), "location");
    // Scrolling marks the section in view.
    await dialog.locator(".vcp-sheet-body").evaluate((body) => { body.scrollTop = 0; });
    await page.waitForFunction(() => document.querySelector('.vcp-index [aria-current]')?.textContent === "Listening");
    await link("Talker").click();
    assert.equal(await inView("Talker"), true);

    // The model pickers: search, a row per model, keyboard use. Escape closes, and the focus goes back to the button.
    const sttButton = dialog.getByRole("button", { name: /^Speech to text Moonshine base/ });
    assert.match(await sttButton.textContent(), /\d+ models/);
    await sttButton.click();
    const picker = page.getByRole("dialog", { name: "Speech to text", exact: true });
    const search = picker.getByRole("searchbox", { name: "Search models" });
    assert.equal(await search.evaluate((el) => el === document.activeElement), true);
    assert.ok(await picker.getByRole("button", { pressed: true }).count() === 1);
    await search.fill("moonshine tiny");
    await picker.getByRole("button", { name: "Moonshine tiny", exact: true }).waitFor();
    assert.equal(await picker.getByRole("button", { name: "Whisper tiny.en", exact: true }).count(), 0);
    await picker.getByText(/^\d+ of \d+ models$/).waitFor();
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    assert.equal(await sttButton.evaluate((el) => el === document.activeElement), true);

    const ttsButton = dialog.getByRole("button", { name: /^Engine Kokoro 82M/ });
    assert.match(await ttsButton.textContent(), /first audio 516 ms on Monolith's GPU.*22 engines/);
    await ttsButton.click();
    const voices = page.getByRole("dialog", { name: "Voice engine", exact: true });
    // Each engine has a sample; each has its first audio on Monolith's GPU, or nothing where it was not measured.
    assert.equal(await voices.getByRole("button", { name: /^Play a sample of / }).count(), 22);
    const rowOf = (name) => voices.getByRole("row").filter({ has: page.getByRole("button", { name, exact: true }) });
    assert.equal(await rowOf("Kokoro 82M").locator(".vcp-m-first").textContent(), "516 ms");
    assert.equal(await rowOf("SpeechT5").locator(".vcp-m-first").textContent(), "");
    assert.match(await rowOf("Orpheus 3B 0.1").textContent(), /GPU only/);
    assert.match(await rowOf("Piper").textContent(), /CPU only/);
    await fit(page);
    await shot("picker");
    if (size !== "390x844") {
        // The row's sample plays what "Play sample" plays for that engine (here: the preview loads Kokoro's worker).
        await voices.getByRole("button", { name: "Play a sample of Kokoro", exact: true }).click();
        await voices.getByRole("button", { name: "Stop the sample of Kokoro", exact: true }).waitFor();
        assert.deepEqual(await page.evaluate(() => [voiceMediaStub.workers.tts.load.type, voiceMediaStub.workers.tts.load.voice]), ["load", "af_heart"]);
        await voices.getByRole("button", { name: "Stop the sample of Kokoro", exact: true }).click();
    }
    await voices.getByRole("button", { name: "Done", exact: true }).click();
    assert.equal(await ttsButton.evaluate((el) => el === document.activeElement), true);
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
    const more = (name) => dialog.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    const toggle = (name) => dialog.getByRole("switch", { name, exact: true }).click();
    const pick = (name, value) => dialog.getByRole("combobox", { name, exact: true }).selectOption(value);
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
    await more("More for listening");
    await more("More for the voice");
    await more("More for the talker");
    await slide("Speech starts after", 256);
    await slide("Speech stops after", 224);
    await slide("Done when sure above", 0.75);
    await dialog.getByRole("button", { name: /^Speech to text Moonshine base/ }).click();
    const sttPicker = page.getByRole("dialog", { name: "Speech to text", exact: true });
    await sttPicker.getByRole("searchbox").fill("tiny");
    await sttPicker.getByRole("button", { name: "Moonshine tiny", exact: true }).click();
    assert.equal(await sttPicker.getByRole("button", { name: "Moonshine tiny", exact: true }).getAttribute("aria-pressed"), "true");
    await sttPicker.getByRole("button", { name: "Done", exact: true }).click();
    await dialog.getByRole("button", { name: /^Speech to text Moonshine tiny/ }).waitFor();
    await pick("Speech to text device", "wasm");
    await pick("First phrase cut", "sentence");
    await pick("Longest answer", "600");
    await pick("Turns of history it reads", "40");
    await toggle("Start early");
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
    // Talk shows the reply as a live caption, and the user's words above it; Transcript keeps the whole talk.
    await page.locator("#captions").getByText("Can we test the call?").waitFor();
    await page.waitForFunction(() => document.querySelector("#capPi").textContent.includes("I am here. What should we work on?"));
    const viewTab = (name) => page.getByRole("tablist", { name: "Call views" }).getByRole("tab", { name });
    await viewTab("Transcript").click();
    await page.locator("#chat .assistant").getByText("I am here. What should we work on?").waitFor();
    assert.deepEqual(await read(() => voiceHarness.turns.map(({ model, max_tokens }) => [model, max_tokens])), [["grok-4-7-build-fast", 600]]);
    await viewTab("Timings").click();
    await page.locator("#summary").getByText(/This turn:/).waitFor();
    assert.equal(await page.locator("#fall li").count(), 7);
    await viewTab("Talk").click();
    assert.equal(await read(() => voiceHarness.reports.length), 0);
    // The session's board comes as a "tasks" event: the Work tab's lanes, its badge, and a banner in Talk.
    // The agent's lines go to Work's log, not to the transcript.
    await media(() => {
        voiceHarness.emit("thinker", { session: "demo", kind: "tool", text: "read src/greet.js" });
        const side = (id, state, extra = {}) => ({ id, state, title: `Task ${id}`, workItem: `w${id}`, items: [{ id: `w${id}`, goal: `Task ${id}`, asks: [] }],
            approval: null, answer: null, merge: null, stop: null, queued: 0, ...extra });
        voiceHarness.emit("tasks", { session: "demo", cap: 3, active: 1, starting: [], queued: [{ id: "t1", text: "Later work" }], sides: [
            side(3, "needs-approval", { approval: { tool: "bash", text: "npm test" } }),
            side(5, "conflict", { answer: "renamed", merge: { state: "conflict", text: "conflict with main in lib.js", files: ["lib.js"] } }),
            side(2, "ready", { answer: "done", merge: { state: "verified", text: "verified", files: [] } }),
        ] });
    });
    await page.locator("#needsBanner").getByText("Side task 3 needs approval").waitFor();
    assert.equal(await page.locator("#workCount").textContent(), "2 need you");
    assert.equal(await page.locator("#chat .agent").count(), 0);
    await page.locator("#needsBanner").click();
    assert.equal(await viewTab("Work").getAttribute("aria-selected"), "true");
    const work = page.getByRole("tabpanel", { name: "Work" });
    await work.getByText("1 of 3 side tasks working · 1 waiting").waitFor();
    assert.deepEqual(await work.locator(".vcp-lane h3").allTextContents(), ["Needs you 2", "Working 1", "Ready to merge 1"]);
    assert.equal(await work.getByRole("button", { name: /^Open/ }).count(), 3);
    await work.getByRole("log").getByText("ran read src/greet.js").waitFor();
    await fit(page);
    await viewTab("Talk").click();
    const cancels = await read(() => voiceMediaStub.workers.tts.sent.filter((msg) => msg.type === "cancel").length);
    await media(() => voiceMediaStub.workers.vad.emit({ type: "speech-start", inputEpoch: 2 }));
    assert.equal(await read(() => voiceMediaStub.workers.tts.sent.filter((msg) => msg.type === "cancel").length), cancels);
    await end();
    await waitPhase("Ready to call");
    assert.deepEqual(await read(() => [voiceMediaStub.stopped, voiceMediaStub.closed, voiceMediaStub.terminated]), [1, 1, 3]);
    // After a conversation, Talk shows a short "Last call" card with a link to the transcript.
    // The board is not live after the call: no banner and no badge.
    assert.deepEqual([await page.locator("#needsBanner").isHidden(), await page.locator("#workCount").isHidden()], [true, true]);
    const last = page.getByRole("region", { name: "Last call" });
    await last.getByText("Pi: I am here. What should we work on?").waitFor();
    await last.getByRole("button", { name: "Transcript" }).click();
    assert.equal(await viewTab("Transcript").getAttribute("aria-selected"), "true");
    await viewTab("Talk").click();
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
    await dialog.getByRole("button", { name: "Reset to defaults", exact: true }).click();
    await dialog.getByRole("button", { name: /^Speech to text Moonshine base/ }).waitFor();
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

async function workChecks(page) {
    await page.goto(preview.url);
    const phase = page.locator("#phase");
    await page.getByRole("button", { name: "Start call", exact: true }).click();
    await phase.getByText("Loading models · 120 / 380 MB", { exact: true }).waitFor();
    await page.evaluate(() => voiceMediaStub.finishLoad());
    await phase.getByText("Listening", { exact: true }).waitFor();

    const utterance = (text, task) => page.evaluate(({ text, task }) => {
        voiceMediaStub.transcript = text;
        voiceMediaStub.holdSpeech = Boolean(task);
        voiceHarness.nextTask = task;
        const { vad } = voiceMediaStub.workers;
        const at = performance.timeOrigin + performance.now();
        vad.emit({ type: "speech-start" });
        vad.emit({ type: "turn-end", reason: "smart-turn", p: 0.95, ms: 1, audio: new Float32Array(16000), at, speechEndAt: at - 200 });
    }, { text, task });
    const task = "Please work on the release notes";
    await utterance(task, "Write release notes");
    await page.waitForFunction(() => voiceMediaStub.workers.tts.sent.some((msg) => msg.type === "say" && msg.text === "I queued that as a side task."));
    assert.deepEqual(await page.evaluate(() => [voiceHarness.turns.length, voiceHarness.toolRequests.length]), [1, 1],
        "One tool call, with a direct confirmation from the queue and no second model call");
    const next = "What did I just ask?";
    // No audio from the receipt has played yet. This utterance interrupts it.
    await utterance(next);
    await page.waitForFunction(() => voiceHarness.turns.length === 2);
    assert.deepEqual(await page.evaluate(() => [voiceHarness.turns[1].messages.at(-1).content, voiceHarness.toolRequests.length]), [next, 1],
        "Interrupting the confirmation never carries the already-filed words into the next request");

    await page.evaluate(() => voiceHarness.emit("thinker", { session: "demo", kind: "helper", tool: "side task 1", text: "Done", deliveryId: "visible", fork: 1 }));
    await page.waitForFunction(() => voiceHarness.acknowledged.includes("visible"));
    await page.locator("#end").click();
    await phase.getByText("Ready to call", { exact: true }).waitFor();
    await page.evaluate(() => voiceHarness.emit("thinker", { session: "demo", kind: "helper", tool: "side task 1", text: "Done", deliveryId: "late", fork: 1 }));
    assert.deepEqual(await page.evaluate(() => voiceHarness.acknowledged), ["visible"], "A call that already ended cannot acknowledge a result");
    console.log("Voice task: direct receipt, interruption without replay, and result acknowledgement passed");
}

try {
    browser = await chromium.launch({
        executablePath: "/home/nohj/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome",
        chromiumSandbox: true,
        args: ["--disable-gpu", "--renderer-process-limit=2", "--num-raster-threads=2"],
        env: { ...process.env, XDG_CACHE_HOME: temp, XDG_CONFIG_HOME: temp },
    });
    if (process.env.VCP_CHECK_WORK_ONLY === "1") {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
        page.setDefaultTimeout(5000);
        await page.addInitScript(stubMedia);
        await workChecks(page);
        await page.close();
    }
    for (const [width, height] of process.env.VCP_CHECK_WORK_ONLY === "1" ? [] : [[390, 844], [1280, 800], [360, 844]]) {
        const size = `${width}x${height}`;
        const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
        page.setDefaultTimeout(4000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.addInitScript(stubMedia);
        // The settings preview resumes its audio context before it loads an engine.
        await page.addInitScript(() => { AudioContext.prototype.resume ??= async () => {}; });
        await viewChecks(page, size);
        if (width === 390) {
            await callChecks(page);
            await workChecks(page);
        }
        assert.deepEqual(errors, []);
        await page.close();
        console.log(`${size}: panel, settings, and picker checks passed`);
    }
} finally {
    await browser?.close();
    preview.stop();
    await rm(temp, { recursive: true, force: true });
}
