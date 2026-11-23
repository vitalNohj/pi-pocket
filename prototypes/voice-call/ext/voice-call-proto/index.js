// PROTOTYPE, throwaway: the browser module of voice-call-proto. A "Voice call" panel in the session: its button is in
// the session's top bar (and a tile in the places on a phone), as the design puts the call button on each session.
// The panel and settings sheet share the preferences of the person who opened the tab.
import { createPrefs, createSettingsSheet, menuHint, mount } from "./app.js";

export const pocketApi = 1;

/** A phone handset, as a 24×24 stroked path. */
const PHONE =
    "M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2";

const base = new URL(".", import.meta.url).href;

export default function setup(pocket) {
    const { html, useEffect, useRef } = pocket;

    pocket.style("look.css");
    const prefs = createPrefs({
        get: () => pocket.api("prefs"),
        put: (body) => pocket.api("prefs", body, { method: "PUT" }),
        models: () => pocket.api("models"),
        onError: (message) => pocket.notify("error", message),
    });
    pocket.sheet({ id: "settings", title: "Voice calls", component: createSettingsSheet(pocket, prefs), wide: true });
    const menu = pocket.menu({ id: "settings", label: "Voice calls", hint: menuHint(prefs.get()), sheet: "settings" });
    const stopMenu = prefs.subscribe((data) => menu.update({ hint: menuHint(data) }));
    prefs.refresh();

    let n = 0;

    /** Streams one talker reply: words come as `delta` events while the route runs; its answer has the whole text. */
    async function talk(payload, signal, onDelta) {
        const id = `${Date.now()}-${++n}`;
        let got = "";
        let firstEvent = null;
        const t0 = performance.now();
        const stop = pocket.on("delta", (event) => {
            if (event?.id === id && !signal.aborted) {
                firstEvent ??= Math.round(performance.now() - t0);
                got += event.text;
                onDelta(event.text);
            }
        });

        try {
            const { text, server } = await pocket.api("talk", { ...payload, id, sentAt: Date.now() }, { signal });
            const answered = Math.round(performance.now() - t0);

            // Words whose event was dropped or late.
            if (!signal.aborted && text.length > got.length && text.startsWith(got)) {
                onDelta(text.slice(got.length));
            }

            // firstEvent: when the first words reached this page through the app's event stream (null: none did, and
            // the words came only with the route's answer at `answered`).
            return { server, roundTrip: answered, answered, firstEvent, gotByEvent: got.length, total: text.length };
        } finally {
            stop();
        }
    }

    function VoiceCall() {
        const element = useRef(null);

        useEffect(() => mount(element.current, {
            base,
            talk,
            prefs,
            openSettings: () => pocket.openSheet("settings"),
            report: (data) => pocket.api("timings", data),
        }), []);

        return html`<div ref=${element} data-no-swipe></div>`;
    }

    // First in the top bar, before Subagents and Files: the call is the session's main action.
    pocket.panel({ id: "call", title: "Voice call", component: VoiceCall, iconPath: PHONE, wide: true });
    // The listed items take the places they had, in this order: the call goes before them all.
    pocket.arrange?.("topbar", {
        order: ["ext:voice-call-proto:call", "core:subagents", "core:changes", "core:peeks", "core:files", "core:browser"],
    });
    pocket.launcher({
        id: "call",
        label: "Voice call (prototype)",
        detail: "Talk with a fast model, to test how a voice call feels",
        iconPath: PHONE,
        keywords: ["voice", "call", "talk", "speech"],
        panel: "call",
    });

    return stopMenu;
}
