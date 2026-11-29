import { isId, isText, lastCompletedDictation, onlyKeys } from "../../protocol/index.mjs";
import { boolean, choice } from "../../protocol/state.mjs";
import { connectionError } from "../connection/probe.mjs";
import { engineModelLimitation, SpeechEngine } from "./engine.mjs";
import { loadExtension } from "./extension.mjs";
import { dictationKeyProblem } from "./keys.mjs";
import { SpeechModels } from "./models.mjs";

// Mono, signed 16-bit LE at 16 kHz. 50 ms fits the controller's bound on a single JSON string.
export const FRAME_SAMPLES = 800;
const FRAME_BYTES = FRAME_SAMPLES * 2;
const SESSION_MS = 120_000;
const MAX_FRAMES = SESSION_MS / 50 + 1;
const MAX_TEXT = 6000;
const RECENT_LIMIT = 5;
const PREVIEW_LIMIT = 200;
const opaque = (value) => typeof value === "string" && /^[\da-f]{32}$/.test(value);
const noData = (value) => value === undefined;
const target =
    (extra = []) =>
    (data) =>
        onlyKeys(data, ["generation", "scope", ...extra]) &&
        isId(data.generation) &&
        opaque(data.scope);
const request =
    (extra = []) =>
    (data) =>
        target(["id", ...extra])(data) && opaque(data.id);
const anywhereRequest =
    (extra = []) =>
    (data) =>
        onlyKeys(data, ["id", ...extra]) && opaque(data.id);
const keyAccess = choice("ready", "permission", "unavailable");
const microphoneAccess = choice("ready", "prompt", "blocked", "unknown");
const notReady = () =>
    connectionError(
        "dictation-unavailable",
        "Select a speech model and open an editable Pi Pocket composer with Offline dictation enabled.",
    );
const busy = () =>
    connectionError("dictation-busy", "Finish the current dictation or model change first.");

export function pcmFrame(encoded) {
    if (
        typeof encoded !== "string" ||
        encoded.length !== Math.ceil(FRAME_BYTES / 3) * 4 ||
        !/^[\w+/]+={2}$/.test(encoded)
    ) {
        return null;
    }

    const bytes = Buffer.from(encoded, "base64");

    return bytes.length === FRAME_BYTES && bytes.toString("base64") === encoded ? bytes : null;
}

export async function registerDictation(
    desktop,
    { folder, root, extension, engine = new SpeechEngine(root) },
) {
    const { platform } = desktop.snapshot();

    desktop.registerPreference(
        "dictation",
        "key",
        "default",
        (key) => !dictationKeyProblem(key, platform),
    );
    desktop.registerPreference("dictation", "keyMode", "both", choice("hold", "tap", "both"));
    desktop.registerPreference("dictation", "live", true, boolean);
    desktop.registerPreference("dictation", "words", "", (value) => isText(value, 2000));
    desktop.registerPreference("dictation", "destination", "paste", choice("paste", "copy"));
    desktop.registerPreference("dictation", "sound", true, boolean);

    let catalogue;
    let models;

    try {
        catalogue = extension ?? (await loadExtension(root));
        models = new SpeechModels(folder, catalogue);
        await models.open();
    } catch {
        desktop.setSlice("dictation", {
            message:
                "Speech models are not available. Check device storage or reinstall Pi Pocket.",
        });

        return;
    }

    const { MODELS, modelById, modelSize, Phrases, cleanWords } = catalogue;
    const entries = MODELS.map(({ id, name, languages, license, recommended }) => {
        const bytes = modelSize(modelById(id));

        return {
            id,
            name,
            languages,
            license,
            recommended,
            bytes,
            limitation: engineModelLimitation(bytes),
        };
    });
    const limitation = (id) => entries.find((entry) => entry.id === id)?.limitation;
    const targets = new Map();
    let record = null;
    let recent = [];
    let nextRecentId = 0;
    let job = null;
    let progress = null;

    const current = ({ generation, scope, anywhere }) =>
        anywhere
            ? desktop.dictationPreferences.anywhere
            : desktop.activeGeneration === generation && targets.get(scope) === generation;
    const same = (data, anywhere) =>
        record &&
        record.anywhere === anywhere &&
        record.id === data.id &&
        (anywhere || (record.scope === data.scope && record.generation === data.generation));
    const selected = () => modelById(models.selected);
    const ready = () => !job && models.selected && !limitation(models.selected);
    const publish = () =>
        desktop.setSlice("dictation", {
            status: "available",
            selected: models.selected,
            models: entries.map((entry) => ({
                ...entry,
                installed: models.installed.includes(entry.id),
            })),
            progress,
            busy: Boolean(job || record),
            recording: Boolean(record && !record.finishing),
            canDictate: Boolean(
                (record ? !record.finishing : ready()) &&
                [...targets.values()].includes(desktop.activeGeneration),
            ),
            anywhereReady: Boolean(!record && ready()),
            anywhereActive: Boolean(record?.anywhere),
            // Keep the snapshot small even when recognition returns long or JSON-escaped text.
            recent: recent.map(({ id, at, source, status, text }) => ({
                id,
                at,
                source,
                status,
                preview:
                    text.length <= PREVIEW_LIMIT
                        ? text
                        : `${text.slice(0, PREVIEW_LIMIT).toWellFormed()}…`,
            })),
        });

    desktop.registerDictationHistoryReset(() => {
        recent = [];

        if (record) {
            record.discardFromHistory = true;
        }
    });

    function remember(session, status) {
        const text = (status === "complete" ? session.settled : session.heard)?.trim();
        const { generation } = session;

        if (
            !text ||
            session.discardFromHistory ||
            generation !== desktop.activeGeneration ||
            !current(session)
        ) {
            return;
        }

        recent.unshift({
            id: ++nextRecentId,
            generation,
            text,
            at: Date.now(),
            source: session.anywhere ? "anywhere" : "pi-pocket",
            status,
        });
        recent.length = Math.min(recent.length, RECENT_LIMIT);
    }

    function copyRecent(entry) {
        if (
            !entry ||
            entry.generation !== desktop.activeGeneration ||
            (entry.source === "anywhere" && !desktop.dictationPreferences.anywhere)
        ) {
            throw connectionError("dictation-recent", "There is no recent dictation to copy.");
        }

        // This action belongs to the active connection, not a recording or the current window.
        const command = entry.source === "anywhere" ? "dictation.anywhere.copy" : "dictation.copy";

        return desktop.callHost(command, { generation: entry.generation, text: entry.text });
    }

    function event(session, type, fields = {}) {
        if (current(session)) {
            const { id, scope, generation, anywhere } = session;
            const address = anywhere ? { id } : { id, scope, generation };

            void desktop
                .callHost(anywhere ? "dictation.anywhere.event" : "dictation.event", {
                    ...address,
                    type,
                    ...fields,
                })
                .catch(() => {});
        }
    }

    function clear(session, status) {
        if (record === session) {
            clearTimeout(session.timer);
            record = null;

            if (status) {
                remember(session, status);
            }

            if (status !== "complete") {
                session.phrases?.cancel();
                engine.drop();
            } else {
                engine.idle();
            }

            publish();
        }
    }

    function fail(session, message) {
        if (session === record) {
            event(session, "error", { message });
            clear(session, "error");
        }
    }

    function expire(session) {
        if (session === record) {
            event(session, "stop");
            session.timer = setTimeout(
                () => fail(session, "The microphone did not stop in time."),
                5000,
            ).unref();
        }
    }

    const known = (data) => onlyKeys(data, ["model"]) && Boolean(modelById(data.model));

    async function change(kind, id) {
        if (record || job) {
            throw busy();
        }

        const reason = limitation(id);

        if (reason && kind !== "remove") {
            throw connectionError("dictation-model-unsupported", reason);
        }

        job = new AbortController();
        progress = { kind, id };
        publish();

        try {
            if (kind === "download") {
                const signal = AbortSignal.any([job.signal, AbortSignal.timeout(12 * 60_000)]);

                await models.install(id, signal, (written, total) => {
                    progress = { kind, id, written, total };
                    publish();
                });
            } else if (models.installed.includes(id)) {
                await engine.drop();

                if (kind === "remove") {
                    await models.remove(id);
                } else {
                    await models.select(id);
                }
            } else {
                throw new Error("Download the model first.");
            }
        } catch (error) {
            if (!job.signal.aborted) {
                if (error?.code === "dictation-model-space") {
                    throw connectionError(error.code, error.message);
                }

                throw connectionError(
                    "dictation-model",
                    kind === "download"
                        ? "Could not download or verify the model. Check disk space and your connection, then try again."
                        : "Could not change the installed model. Try again.",
                );
            }
        } finally {
            job = progress = null;
            publish();
        }
    }

    desktop.registerHostReport("dictation.attach", target(), (data) => {
        if (data.generation === desktop.activeGeneration) {
            for (const [scope, generation] of targets) {
                if (generation !== data.generation) {
                    targets.delete(scope);
                }
            }

            if (targets.size < 32) {
                targets.set(data.scope, data.generation);
                publish();
            }
        }
    });
    desktop.registerHostReport("dictation.detach", target(), (data) => {
        if (targets.get(data.scope) === data.generation) {
            targets.delete(data.scope);

            // A detach can be an account change. Do not retain history for that connection.
            if (data.generation === desktop.activeGeneration) {
                recent = [];
            }

            if (record?.scope === data.scope) {
                clear(record);
            } else {
                publish();
            }
        }
    });

    async function start(data, anywhere) {
        if (record) {
            throw busy();
        }

        if (!current({ ...data, anywhere }) || !ready()) {
            throw anywhere
                ? connectionError(
                      "dictation-unavailable",
                      "Turn on Dictate anywhere and select a speech model first.",
                  )
                : notReady();
        }

        const session = (record = {
            ...data,
            generation: anywhere ? desktop.activeGeneration : data.generation,
            anywhere,
            frames: 0,
            finishing: false,
            half: null,
        });
        const model = selected();
        const prefs = desktop.dictationPreferences;
        const words = model.family === "parakeet" ? cleanWords(prefs.words) : [];

        publish();

        try {
            await engine.warm(model.id, models.folder(model.id), words);

            if (record !== session || !current(session)) {
                throw new Error("The composer changed.");
            }
        } catch {
            clear(session);

            throw connectionError(
                "dictation-engine",
                "The speech model did not start. Try a smaller model or download it again.",
            );
        }

        session.phrases = new Phrases({
            live: prefs.live,
            seconds: model.family === "whisper" ? 20 : 30,
            decode: (samples) => engine.decode(samples),
            publish: ({ results }) => {
                if (record !== session || !current(session)) {
                    return;
                }

                const parts = results.map((result) => ({
                    text: result[0].transcript,
                    final: result.isFinal,
                }));
                const heard = parts.map(({ text }) => text).join(" ");

                if (heard.length > MAX_TEXT || parts.length > 64) {
                    fail(session, "The dictation is too long. Start another recording.");

                    return;
                }

                session.heard = heard;
                session.settled = parts
                    .filter(({ final }) => final)
                    .map(({ text }) => text)
                    .join(" ");
                event(session, "result", { parts });
            },
            error: () =>
                fail(session, "Recognition stopped. Try a shorter recording or a smaller model."),
        });
        session.timer = setTimeout(() => expire(session), SESSION_MS).unref();
    }

    function frame(data, anywhere) {
        if (!same(data, anywhere) || !current(record) || record.finishing || !record.phrases) {
            return;
        }

        if (++record.frames > MAX_FRAMES) {
            fail(record, "The recording exceeded its time limit.");

            return;
        }

        const bytes = pcmFrame(data.pcm);

        if (!record.half) {
            record.half = bytes;

            return;
        }

        record.phrases.accept(samples(record.half, bytes));
        record.half = null;
    }

    async function stop(data, anywhere) {
        if (!same(data, anywhere) || !current(record) || record.finishing || !record.phrases) {
            return;
        }

        const session = record;

        session.finishing = true;
        clearTimeout(session.timer);
        publish();

        if (session.half) {
            session.phrases.accept(samples(session.half, Buffer.alloc(FRAME_BYTES)));
            session.half = null;
        }

        const heard = await session.phrases.finish();

        if (session === record) {
            event(
                session,
                heard ? "end" : "empty",
                heard && anywhere ? { text: session.settled } : {},
            );
            clear(session, "complete");
        }
    }

    for (const [prefix, validate, anywhere] of [
        ["dictation", request, false],
        ["dictation.anywhere", anywhereRequest, true],
    ]) {
        desktop.registerHostReport(`${prefix}.start`, validate(), (data) => start(data, anywhere));
        desktop.registerHostReport(
            `${prefix}.frame`,
            (data) => validate(["pcm"])(data) && Boolean(pcmFrame(data.pcm)),
            (data) => frame(data, anywhere),
        );
        desktop.registerHostReport(`${prefix}.stop`, validate(), (data) => stop(data, anywhere));

        for (const [operation, status] of [
            ["cancel", "canceled"],
            ["fail", "error"],
        ]) {
            desktop.registerHostReport(`${prefix}.${operation}`, validate(), (data) => {
                if (same(data, anywhere)) {
                    clear(record, status);
                }
            });
        }
    }

    desktop.registerHostReport(
        "dictation.anywhere.permissions",
        (data) =>
            onlyKeys(data, ["key", "microphone"]) &&
            keyAccess(data.key) &&
            microphoneAccess(data.microphone),
        (data) => {
            if (!desktop.dictationPreferences.anywhere) {
                recent = recent.filter(({ source }) => source !== "anywhere");

                if (record?.anywhere) {
                    clear(record);
                } else {
                    publish();
                }
            }

            desktop.setSlice("dictation", { permissions: data });
        },
    );
    desktop.registerHostCommand(
        "dictation.anywhere.event",
        anywhereRequest(["type", "parts", "message", "text"]),
    );
    desktop.registerHostCommand(
        "dictation.anywhere.copy",
        (data) =>
            onlyKeys(data, ["generation", "text"]) &&
            (data.generation === 0 || isId(data.generation)) &&
            isText(data.text, MAX_TEXT) &&
            data.text.length > 0,
    );

    for (const operation of ["cancel", "ask", "systemSettings"]) {
        const action = `dictation.anywhere.${operation}`;

        desktop.registerHostCommand(action, noData);
        desktop.registerAction(action, noData, () => desktop.callHost(action));
    }

    desktop.registerHostCommand("dictation.event", (data) =>
        request(["type", "parts", "message"])(data),
    );
    desktop.registerHostCommand("dictation.toggle", noData);
    desktop.registerHostCommand(
        "dictation.copy",
        (data) =>
            onlyKeys(data, ["generation", "text"]) &&
            isId(data.generation) &&
            isText(data.text, MAX_TEXT) &&
            data.text.length > 0,
    );
    desktop.registerAction("dictation.toggle", noData, () => desktop.callHost("dictation.toggle"));
    desktop.registerAction("dictation.copyLast", noData, () =>
        copyRecent(lastCompletedDictation(recent, desktop.dictationPreferences.anywhere)),
    );
    desktop.registerAction(
        "dictation.copyRecent",
        (data) => onlyKeys(data, ["id"]) && isId(data.id),
        ({ id }) => copyRecent(recent.find((entry) => entry.id === id)),
    );
    desktop.registerAction("dictation.clearRecent", noData, () => {
        recent = [];
        publish();
    });

    for (const kind of ["select", "download", "remove"]) {
        desktop.registerAction(`dictation.${kind}`, known, ({ model }) => change(kind, model));
    }

    desktop.registerHostCommand("dictation.showFolder", noData);
    desktop.registerAction("dictation.showFolder", noData, async () => {
        try {
            await models.ensureFolder();
        } catch {
            throw connectionError("dictation-model-folder", "The model folder is not available.");
        }

        return desktop.callHost("dictation.showFolder");
    });
    desktop.registerAction("dictation.cancelDownload", noData, () => {
        if (progress?.kind === "download") {
            job?.abort();
        }
    });
    publish();
}

function samples(a, b) {
    const output = new Float32Array(FRAME_SAMPLES * 2);

    for (let i = 0; i < FRAME_SAMPLES; i++) {
        output[i] = a.readInt16LE(i * 2) / 32768;
        output[i + FRAME_SAMPLES] = b.readInt16LE(i * 2) / 32768;
    }

    return output;
}
