// The installed app supplies the key and bridge. Use the installed composer control with a stand-in microphone.
import { controlFocusedDictation, registerDictationProvider, useDictation } from "./voice.js";
import { showPip } from "./store.js";

const draft = document.querySelector("#draft");
const pip = document.querySelector("#pip");
const listening = document.querySelector("#listening");
const settings = document.querySelector("#settings");
let sent = Promise.resolve();

const report = (signal) => {
    sent = sent.then(() => fetch(`/signal/${signal}`, { method: "POST" }));
};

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
        nativeEscape.onclick = () => {
            pip.focus();
            const recognition = new connection.Recognition();

            recognition.onerror = ({ error }) =>
                report(error === "aborted" ? "native-abort" : "native-error");
            recognition.start();
            report("native-start");
        };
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
