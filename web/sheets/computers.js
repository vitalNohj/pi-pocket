// Runners (`src/server/runners.ts`): this server and other computers that run sessions' tools. The parts of the
// Access sheet (`access-sheet.js`) about a computer itself, not about who has what there: link one with a one-time
// code, its state and tools, its browser settings (network and downloads; this server's downloads alone), link it
// again, unlink it, the shape its sessions are marked with, and the limits on linking.
// A runner trusts its server after the link: its settings are kept here and sent to it.
import { useRef, useState } from "preact/hooks";
import { COMPUTER_SHAPES, defaultShape, isShapeId } from "../computer-shapes.js";
import { StateMark } from "../state-mark.js";
import { api, attempt, notify, serverInSentence, store } from "../store.js";
import { copyText, html, Icon, Loader, Switch, timeAgo } from "../ui.js";
import { inCharge, keep, THIS_SERVER } from "./access.js";

/** What a computer is doing now, in a few words. */
export function status(runner) {
    // Its linker is a viewer now: connected or not, nothing starts or runs there.
    if (runner.blocked) {
        return runner.online ? "Blocked · connected" : "Blocked";
    }

    if (runner.online) {
        return "Online";
    }

    if (runner.away) {
        return "Offline, its work waits";
    }

    if (!runner.lastSeen) {
        return "Waiting to connect";
    }

    const ago = timeAgo(runner.lastSeen);

    return `Offline · seen ${ago === "now" ? "just now" : `${ago} ago`}`;
}

/** Its system, in words people use: macOS, not darwin. */
export function system(runner) {
    const name = { macos: "macOS", darwin: "macOS", linux: "Linux", windows: "Windows" }[runner.os];

    return name ?? runner.os ?? "";
}

/** A line to copy: a command, the address, or the code, with its copy button. */
function Copyable({ text, label }) {
    return html`<div class="runner-copy">
        ${label && html`<span class="runner-copy-label">${label}</span>`}
        <code class="runner-copy-text">${text}</code>
        <button
            class="icon-button"
            aria-label=${`Copy ${label ?? "command"}`}
            title="Copy"
            onClick=${() => copyText(text).then(() => notify("info", "Copied."))}
        >
            <${Icon} name="copy" size=${16} />
        </button>
    </div>`;
}

/** The address and code for the runner on that computer, and how to get a runner there. */
export function LinkSteps({ made, onDone }) {
    const server = location.origin;
    const minutes = Math.max(1, Math.round((made.expiresAt - Date.now()) / 60000));

    return html`<div class="sheet-page runner-link">
        <h3 class="sheet-page-title">Link ${made.name}</h3>
        <${TrustNote} />
        <p class="muted small">Give the runner on ${made.name} this address and code:</p>
        <${Copyable} label="Address" text=${server} />
        <${Copyable} label="Code" text=${made.code} />
        <div class="group-title">No runner there yet?</div>
        <ol class="runner-steps">
            <li>
                <div>
                    ${
                        made.command === "pi-pocket-runner"
                            ? "Install the runner (Node.js 22.19 or newer):"
                            : "Install Pi Pocket (Node.js 22.19 or newer):"
                    }
                </div>
                <${Copyable} text=${`npm install -g ${made.package}`} />
            </li>
            <li>
                <div>Run the runner, choose Link this computer, and enter the address and code:</div>
                <${Copyable} text=${made.command} />
            </li>
        </ol>
        <p class="muted small">
            ${`The code works once and expires in ${minutes} minutes. ${made.name} shows as online here when it connects.`}
        </p>
        ${
            made.fingerprint &&
            html`<p class="muted small">
                This server's key: <code>${made.fingerprint}</code>. <code>${made.command} status</code> on
                ${made.name} shows the same.
            </p>`
        }
        <div class="row">
            <button class="button" onClick=${onDone}>Done</button>
        </div>
    </div>`;
}

/** What linking means for that computer, said where people link: before the code, and with it. */
export function TrustNote() {
    return html`<p class="runner-trust small">
        <strong>The linked computer trusts this server fully.</strong> Sessions there run commands as that computer's
        user, with no sandbox. To limit that, run the runner in a container or VM.
    </p>`;
}

/** How many addresses are locked out or banned from linking, the whole server's pause counted as one. */
export const lockCount = (locks) =>
    locks ? locks.addresses.length + locks.bans.length + (locks.server ? 1 : 0) : 0;

/**
 * Linking limits, a section that folds, last on This server's settings page: linking paused, for one address or the
 * whole server, and the addresses banned for guessing codes, which who is in charge of this server can lift
 * (`link-limits.ts`). One set for the whole server, whichever computer is linked. Closed until someone opens it, but
 * open by itself while anything is locked or banned, with the count in its head: a lock is never out of sight.
 */
export function LinkLocks({ locks, reload }) {
    const count = lockCount(locks);
    const [chosen, setChosen] = useState(null);
    const open = chosen ?? count > 0;
    const until = (time) =>
        new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const since = (time) =>
        new Date(time).toLocaleString([], {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
        });
    const lift = (address) =>
        attempt(async () => {
            await api(`runners/bans?address=${encodeURIComponent(address)}`, undefined, {
                method: "DELETE",
            });
            reload();
        });

    return html`<details
        class="link-limits"
        data-part="linking-limits"
        open=${open}
        onToggle=${(event) => setChosen(event.currentTarget.open)}
    >
        <summary>
            <span class="link-limits-title">Linking limits</span>
            ${count > 0 && html`<span class="pages-badge">${count}</span>`}
            <${Icon} name="down" size=${12} />
        </summary>
        <div class="runner-locks">
            <p class="muted small">
                Wrong link codes are limited. An address locked out 3 times in a week is banned.
            </p>
            ${!locks && html`<${Loader} />`}
            ${locks && count === 0 && html`<p class="muted small">Nothing is locked or banned.</p>`}
            ${
                locks &&
                (locks.server || locks.addresses.length > 0) &&
                html`<div class="runner-trust small" role="status">
                    ${
                        locks.server &&
                        html`<p>
                            <strong>Linking is paused until ${until(locks.server)}</strong>: too many wrong link
                            codes. Open codes were voided.
                        </p>`
                    }
                    ${locks.addresses.map(
                        (lock) => html`<p key=${lock.address}>
                            <strong>${lock.address}</strong> is locked out until ${until(lock.until)}. Lockout
                            ${lock.blocks} of 3 this week.
                        </p>`,
                    )}
                </div>`
            }
            ${
                locks &&
                locks.bans.length > 0 &&
                html`<div class="runner-bans">
                    <div class="group-title">Banned from linking</div>
                    <p class="muted small">
                        Banned for guessing link codes. Lift a ban to let one link again.
                    </p>
                    ${locks.bans.map(
                        (ban) => html`<div class="runner-ban" key=${ban.address}>
                            <span class="mono">${ban.address}</span>
                            <span class="muted small">since ${since(ban.since)}</span>
                            <button class="button ghost" onClick=${() => lift(ban.address)}>Lift</button>
                        </div>`,
                    )}
                </div>`
            }
        </div>
    </details>`;
}

/** Link a computer: name it, get a one-time code, and run the runner there with this address and code. */
export function LinkComputer({ onDone }) {
    const [name, setName] = useState("");
    const [made, setMade] = useState(null);
    const [busy, setBusy] = useState(false);
    const clean = name.trim();

    const make = () =>
        attempt(async () => {
            setBusy(true);

            try {
                setMade({ ...(await api("runners/code", { name: clean })), name: clean });
            } finally {
                setBusy(false);
            }
        });

    if (made) {
        return html`<${LinkSteps} made=${made} onDone=${onDone} />`;
    }

    return html`<div class="sheet-page runner-link">
        <h3 class="sheet-page-title">Link a computer</h3>
        <${TrustNote} />
        <label class="field">
            <span class="label">Name</span>
            <input
                type="text"
                value=${name}
                placeholder="For example: MacBook, Build server"
                maxlength="60"
                autofocus
                onInput=${(event) => setName(event.currentTarget.value)}
                onKeyDown=${(event) => event.key === "Enter" && clean && !busy && make()}
            />
        </label>
        <div class="row wrap">
            <button class="button primary" disabled=${busy || !clean} onClick=${make}>
                Get a link code
            </button>
        </div>
    </div>`;
}

/** Readiness is a hint, not a requirement: tools and sign-ins can be installed later. */
export function Tools({ runner }) {
    const { tools, os } = runner;

    if (!tools) {
        return null;
    }

    const windows = os === "windows" || os === "win32";
    const git =
        os === "darwin"
            ? "xcode-select --install"
            : windows
              ? "winget install Git.Git"
              : "sudo apt install git";
    const gh = os === "darwin" ? "brew install gh" : windows ? "winget install GitHub.cli" : null;

    return html`<div class="muted small">
        ${tools.git ? "git ✓" : html`git not found: <code>${git}</code>`} · ${
            !tools.gh
                ? gh
                    ? html`GitHub: gh not found: <code>${gh}</code>`
                    : html`GitHub: gh not found: <a href="https://github.com/cli/cli#installation" target="_blank" rel="noopener noreferrer">Install gh</a>`
                : tools.github
                  ? "GitHub ✓"
                  : html`GitHub: sign in with <code>gh auth login</code>`
        }
    </div>`;
}

/**
 * What a runner does for its sessions, kept here and sent to it at once (`runner-settings`): whether their browsers use
 * its network, and where their downloads go there. Plain HTTP was chosen on that computer when it was linked.
 */
export function RunnerSettings({ runner }) {
    if (runner.network === undefined) {
        return null;
    }

    return html`<div class="sheet-pane">
        <${Rule}
            runner=${runner}
            name="network"
            label="Share its network with browsers"
            hint=${`On: sessions' browsers reach what ${runner.name} reaches, such as its local servers and home network.`}
            on=${runner.network}
        />
        <${Rule}
            runner=${runner}
            name="helpers"
            label="Let sessions start helpers here"
            hint=${`On: an extension in a session on another computer may start a linked session on ${runner.name}, for someone who may start sessions here.`}
            on=${runner.helpers === true}
        />
        <${ComputerShape} computer=${runner} />
        <${Downloads} computer=${runner} />
        <div class="muted small">
            ${
                runner.allowHttp
                    ? "Plain HTTP to this server: allowed. Link again to change."
                    : "Plain HTTP: only to this computer or a tailnet device. Link again to change."
            }
        </div>
    </div>`;
}

/**
 * This server's name (`POST /api/runners/this-server/settings`, `app.ts` `nameServer`): the name it was given, or none,
 * and then it shows as This server. An empty answer takes the name away. The view the server answers is shown at once.
 */
export function ServerName({ computer }) {
    const mine = inCharge(computer);

    const change = () => {
        const typed = prompt(
            "Name of this server, up to 60 characters; empty for no name",
            computer.named ?? "",
        );

        if (typed !== null) {
            void attempt(async () =>
                keep(
                    await api("runners/this-server/settings", {
                        name: typed === "" ? null : typed,
                    }),
                ),
            );
        }
    };

    return html`<div class=${`setting wrap ${mine ? "" : "disabled"}`} data-part="server-name">
        <div class="grow">
            <div class="small">Name</div>
            <div class="muted small">${computer.named ?? "Not named. It shows as This server."}</div>
        </div>
        <button class="button small ghost" disabled=${!mine} onClick=${change}>Change</button>
    </div>`;
}

/** The states of a session's mark that the picker shows a shape in: the mark's form, and the words for it. */
const SHAPE_STATES = [
    ["fresh", "Not read"],
    ["seen", "Read"],
    ["working", "Working"],
    ["waiting", "Waiting"],
    ["failed", "Failed"],
];

/**
 * The shape a computer's sessions are marked with, wherever a session's state mark is drawn
 * (`POST /api/runners/:id/settings`, `shape`). One side shows the shape, large, with its name and the mark in each
 * state as a session list draws it; the other has every shape. A look at a shape (the pointer over it, or the
 * keyboard's focus on it) shows that one before it is chosen; a tap, or Enter, saves it at once, and every session's
 * mark follows. Two computers can have the same shape. Only who is in charge of the computer gets the shapes to choose.
 */
export function ComputerShape({ computer }) {
    const mine = inCharge(computer);
    const linked = computer.id !== THIS_SERVER;
    // A shape this page does not know (a newer server's) is drawn as the default, as a session's mark is.
    const saved = isShapeId(computer.shape) ? computer.shape : defaultShape(linked);
    // The shape just tapped, until the server answers: the choice shows at once.
    const [pending, setPending] = useState(null);
    const [looked, setLooked] = useState(null);
    const asked = useRef(0);
    const current = pending ?? saved;
    const shown = COMPUTER_SHAPES.find((shape) => shape.id === (looked ?? current));
    const trying = shown.id !== current;

    const choose = async (id) => {
        if (id === current) {
            return;
        }

        const turn = ++asked.current;

        setPending(id);
        keep(
            await attempt(() =>
                api(`runners/${encodeURIComponent(computer.id)}/settings`, {
                    // The default of its kind is kept as no choice.
                    shape: id === defaultShape(linked) ? null : id,
                }),
            ),
        );

        // An answer to an earlier tap does not end the wait for a later one. Refused: the saved shape shows again.
        if (asked.current === turn) {
            setPending(null);
        }
    };

    // The arrow keys move through the shapes as they lie, row by row; Home and End go to the first and the last.
    const move = (event) => {
        const options = [...event.currentTarget.querySelectorAll('[role="radio"]')];
        const at = options.indexOf(document.activeElement);
        const columns = options.filter((each) => each.offsetTop === options[0].offsetTop).length;
        const to = {
            ArrowRight: at + 1,
            ArrowLeft: at - 1,
            ArrowDown: at + columns,
            ArrowUp: at - columns,
            Home: 0,
            End: options.length - 1,
        }[event.key];

        if (at < 0 || to === undefined) {
            return;
        }

        event.preventDefault();
        options[to]?.focus();
    };

    return html`<div class="shape-card" data-part="computer-shape">
        <div>
            <div class="small">Shape</div>
            <div class="muted small">
                ${
                    mine
                        ? "It marks this computer's sessions, wherever they are listed."
                        : "It marks this computer's sessions. Whoever is in charge of the computer chooses it."
                }
            </div>
        </div>
        <div class="shape-panel">
            <div class="shape-preview">
                <div class="shape-now">
                    <span class="shape-tile">
                        <${StateMark}
                            shape=${shown.id}
                            remote=${linked}
                            state="fresh"
                            color="var(--text)"
                            big=${true}
                        />
                    </span>
                    <div>
                        <div class="shape-name">${shown.name}</div>
                        <div class="muted small" data-part="shape-note">
                            ${trying ? "Not chosen yet" : "This computer's shape"}
                        </div>
                    </div>
                </div>
                <div class="shape-states">
                    ${SHAPE_STATES.map(
                        ([state, label]) =>
                            html`<span key=${state} class="shape-state">
                                <${StateMark}
                                    shape=${shown.id}
                                    remote=${linked}
                                    state=${state}
                                    color="var(--text)"
                                />
                                ${label}
                            </span>`,
                    )}
                </div>
            </div>
            ${
                mine &&
                html`<div
                    class="shape-palette"
                    role="radiogroup"
                    aria-label="Shape of this computer's sessions"
                    onKeyDown=${move}
                >
                    ${COMPUTER_SHAPES.map(
                        (shape) =>
                            html`<button
                                key=${shape.id}
                                type="button"
                                class="shape-option"
                                role="radio"
                                data-shape=${shape.id}
                                aria-checked=${shape.id === current}
                                aria-label=${shape.name}
                                title=${shape.name}
                                tabindex=${shape.id === current ? 0 : -1}
                                onClick=${() => choose(shape.id)}
                                onFocus=${() => setLooked(shape.id)}
                                onBlur=${() => setLooked(null)}
                                onPointerEnter=${(event) =>
                                    event.pointerType === "mouse" && setLooked(shape.id)}
                                onPointerLeave=${() => setLooked(null)}
                            >
                                <${StateMark}
                                    shape=${shape.id}
                                    remote=${linked}
                                    state="fresh"
                                    color="var(--text)"
                                    big=${true}
                                />
                            </button>`,
                    )}
                </div>`
            }
        </div>
    </div>`;
}

/**
 * Where the browser downloads of a computer's sessions go (`POST /api/runners/:id/settings`): a runner's folder there,
 * or this server's on this machine; else its temporary folder. The view the server answers is shown at once.
 */
export function Downloads({ computer }) {
    const mine = inCharge(computer);

    const change = () => {
        const typed = prompt(
            computer.id === THIS_SERVER
                ? `Downloads folder on ${serverInSentence()}, absolute; empty for its temporary folder`
                : "Downloads folder there, absolute; empty for its temporary folder",
            computer.downloads ?? "",
        );

        if (typed !== null) {
            void attempt(async () =>
                keep(
                    await api(`runners/${encodeURIComponent(computer.id)}/settings`, {
                        downloads: typed.trim() === "" ? null : typed.trim(),
                    }),
                ),
            );
        }
    };

    return html`<div class=${`setting wrap ${mine ? "" : "disabled"}`}>
        <div class="grow">
            <div class="small">Downloads</div>
            <div class="muted small">
                ${computer.downloads ?? "Temporary folder, which can be cleared when the computer restarts"}
            </div>
        </div>
        <button class="button small ghost" disabled=${!mine} onClick=${change}>Change</button>
    </div>`;
}

/** One on/off rule of a computer kept on the server (`POST /api/runners/:id/settings`), for its linker and the owner. */
export function Rule({ runner, name, label, hint, on }) {
    const mine = inCharge(runner);
    const change = () =>
        attempt(() => api(`runners/${encodeURIComponent(runner.id)}/settings`, { [name]: !on }));

    return html`<div class=${`setting wrap ${mine ? "" : "disabled"}`}>
        <div class="grow">
            <div class="small">${label}</div>
            <div class="muted small">${hint}</div>
        </div>
        <${Switch} on=${on} disabled=${!mine} label=${`${label}: ${on ? "on" : "off"}`} onChange=${change} />
    </div>`;
}

/** Its version, and its architecture, as a short line under its name. */
export function details(runner) {
    return [
        status(runner),
        [system(runner), runner.arch].filter(Boolean).join(" "),
        runner.version && `runner ${runner.version}`,
    ]
        .filter(Boolean)
        .join(" · ");
}

/** What runners are, for the About page. */
export function AboutRunners() {
    return html`<div class="sheet-page">
        <h3 class="sheet-page-title">About runners</h3>
        <p>
            Run a session's commands and files on another of your computers. Pi and the history stay on this server.
        </p>
        <p class="muted">
            The computer connects out, so it needs no open port. Who may use it is set here.
        </p>
    </div>`;
}

/** The Runners item's hint in the menu: how many linked computers are online. */
export function runnersHint() {
    const { runners } = store.state;

    if (runners.length === 0) {
        return "link a computer";
    }

    const online = runners.filter((runner) => runner.online).length;

    return `${online} of ${runners.length} online`;
}
