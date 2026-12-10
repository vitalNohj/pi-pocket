// The installed app supplies the key and bridge. Use the installed composer control with a stand-in microphone.
import { controlFocusedDictation, registerDictationProvider, useDictation } from "./voice.js";
import { showPip } from "./store.js";

const draft = document.querySelector("#draft");
const pip = document.querySelector("#pip");
const listening = document.querySelector("#listening");
const settings = document.querySelector("#settings");
const focusStatus = document.querySelector("#focus-status");
let sent = Promise.resolve();

function showFocus() {
    const active = document.hasFocus() && !document.hidden ? document.activeElement : null;
    const label = active === draft ? "Draft" : active === pip ? "PiP draft" : undefined;

    focusStatus.textContent = label ? `${label} focused` : "No draft focused";
}

for (const type of ["focus", "blur"]) {
    window.addEventListener(type, () => queueMicrotask(showFocus), true);
}

document.addEventListener("visibilitychange", showFocus);
showFocus();

const report = (signal) => {
    sent = sent.then(() => fetch(`/signal/${signal}`, { method: "POST" }));
};

function traceNativeStart(stage, event) {
    const query = new URLSearchParams({
        stage,
        ms: Math.round(performance.now()),
        activation: Number(Boolean(navigator.userActivation?.isActive)),
        focused: Number(document.hasFocus() && document.activeElement === pip),
        trusted: Number(event.isTrusted),
    });

    void fetch(`/trace/native-start?${query}`, { method: "POST" });
}

registerDictationProvider(
    class {
        start() {
            this.target = document.activeElement === pip ? "PiP" : "Draft";
            listening.textContent = `${this.target} listening`;
            report(`${this.target}-start`);
        }
        stop() {
            listening.textContent = `${this.target} stopped`;
            report(`${this.target}-stop`);
            this.onend();
        }
        abort() {
            listening.textContent = `${this.target} canceled`;
            report(`${this.target}-abort`);
        }
    },
);
useDictation({ current: draft }, () => {});
useDictation({ current: pip }, () => {}, { top: true });
const connection = window.pocketDictation?.attach((op) => {
    const handled = controlFocusedDictation(op);

    if (handled) {
        report(op);
    }

    return handled;
});

if (connection) {
    settings.onclick = () => window.pocketDictation.settings();
    const nativeEscape = document.querySelector("#native-escape");

    if (nativeEscape) {
        // Check the real capture bridge with one trusted input event. Synthetic clicks can
        // lose WebKit's transient user activation between pointer down and the click handler.
        pip.addEventListener("keydown", (event) => {
            if (event.code !== "Space" || event.repeat) {
                return;
            }

            event.preventDefault();
            traceNativeStart("keydown", event);
            const recognition = new connection.Recognition();

            recognition.onerror = ({ error }) =>
                report(error === "aborted" ? "native-abort" : "native-error");

            try {
                recognition.start();
            } catch (error) {
                traceNativeStart("rejected", event);

                throw error;
            }

            traceNativeStart("posted", event);
            report("native-start");
        });
    }

    report("ready");
}

draft.addEventListener("keydown", (event) => {
    if (event.code === "KeyC" && (event.ctrlKey || event.altKey)) {
        report("ordinary-chord");
    }
});

document.querySelector("#open-pip").onclick = () => {
    pip.hidden = false;
    showPip();
    pip.focus();
};
