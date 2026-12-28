// Phone notifications: this device subscribes to the server's pushes, and each person picks what they hear about.
import { useEffect, useState } from "preact/hooks";
import { isNetworkError, NETWORK_ERROR_MESSAGE } from "./api-client.js";
import { delegationOn, featureOn } from "./features.js";
import { callHost, hostCan } from "./host.js";
import { api, attempt, notify, sessionUnread, store } from "./store.js";
import { html, Loader, Switch } from "./ui.js";
import { isOwner } from "./roles.js";

const supported =
    "serviceWorker" in navigator && "PushManager" in globalThis && "Notification" in globalThis;

let registering = null;
let syncedUser = null;
let syncingUser = null;

/** The service worker that shows notifications. Push needs a secure page: https, or localhost. */
export function registerWorker() {
    if (!supported || !isSecureContext) {
        return Promise.resolve(null);
    }

    registering ??= navigator.serviceWorker.register("/sw.js").catch(() => null);

    return registering;
}

/**
 * Re-binds an already-granted browser push subscription with the server once per sign-in, without prompting.
 * Handles upgrades (e.g. 0.30.x -> 0.31.0 where legacy subscriptions without device bindings were dropped) while
 * respecting explicit opt-out (turning notifications off unsubscribes in the browser, so `getSubscription()` is null).
 */
export function syncPushSubscription(state) {
    const userId = state?.me?.id;

    if (
        !userId ||
        userId === syncedUser ||
        userId === syncingUser ||
        !supported ||
        !isSecureContext
    ) {
        return;
    }

    if (Notification.permission !== "granted") {
        syncedUser = userId;

        return;
    }

    syncingUser = userId;

    void (async () => {
        try {
            const registration = await registerWorker();

            if (!registration) {
                syncedUser = userId;

                return;
            }

            const current = await registration.pushManager.getSubscription();

            if (!current) {
                syncedUser = userId;

                return;
            }

            const info = await api("push");

            if (
                !info?.publicKey ||
                info.endpoint === current.endpoint ||
                !sameKey(current, info.publicKey)
            ) {
                syncedUser = userId;

                return;
            }

            await api("push/subscribe", { subscription: current.toJSON() });
            syncedUser = userId;
        } catch {
            // Transient network or auth errors leave `syncedUser` unset so the next connected update retries.
        } finally {
            if (syncingUser === userId) {
                syncingUser = null;
            }
        }
    })();
}

/** The count on the icon, null until this page sets it: the service worker may have set one meanwhile. */
let badged = null;
/** What the count was worked out from: it changes only with these, while streaming updates the store many times a second. */
let countedFrom = null;

/**
 * The home-screen icon counts the sessions that need you: a call waits for approval, or the chat has news. An
 * embedder with a badge of its own (`web/host.js`) shows it on its icon and tray instead.
 */
export function updateBadge(state) {
    const embedder = hostCan("badge");

    if ((!embedder && !("setAppBadge" in navigator)) || !state.me) {
        return;
    }

    if (
        countedFrom?.sessions === state.sessions &&
        countedFrom.chatRead === state.chatRead &&
        countedFrom.chatReads === state.chatReads &&
        countedFrom.me === state.me &&
        countedFrom.conversationId === state.conversationId
    ) {
        return;
    }

    countedFrom = {
        sessions: state.sessions,
        chatRead: state.chatRead,
        chatReads: state.chatReads,
        me: state.me,
        conversationId: state.conversationId,
    };
    const count = state.sessions.filter(
        (session) => session.waiting || sessionUnread(session, state),
    ).length;

    if (count === badged) {
        return;
    }

    badged = count;

    if (embedder) {
        callHost("setBadge", count);

        return;
    }

    (count === 0 ? navigator.clearAppBadge() : navigator.setAppBadge(count)).catch(() => {});
}

function keyBytes(base64url) {
    const base64 = base64url
        .replace(/-/g, "+")
        .replace(/_/g, "/")
        .padEnd(Math.ceil(base64url.length / 4) * 4, "=");

    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

function sameKey(subscription, publicKey) {
    const key = subscription.options?.applicationServerKey;

    if (!key) {
        return true;
    }

    const a = new Uint8Array(key);
    const b = keyBytes(publicKey);

    return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** This browser can show notifications at this address: people can still have blocked them. */
export const notificationsPossible = () => supported && isSecureContext;

/** Why this device cannot get notifications, or null when it can. */
function blocker() {
    if (!isSecureContext) {
        return "Notifications need a secure (https) address. Open Pi Pocket through the Cloudflare Tunnel, or through tailscale serve, on this device.";
    }

    if (!supported) {
        return "This browser cannot receive notifications. On iPhone and iPad, add Pi Pocket to the home screen first, then open it from there.";
    }

    if (Notification.permission === "denied") {
        return "Notifications are blocked for this site. Allow them in the browser's site settings, then come back.";
    }

    return null;
}

/** Each kind: its key, title, hint, and when it can come, where that depends on a feature that can be off. */
const KINDS = [
    ["done", "Pi finished", "Runs you took part in"],
    ["approval", "Approvals", "when a call or a question waits for you"],
    ["limit", "Waiting to retry", "when a model request waits ten minutes or more to retry"],
    [
        "stalled",
        "Stalled work",
        "when a subagent or linked session makes no progress past its hard limit, on a computer you are in charge of",
        delegationOn,
    ],
    ["mention", "Mentions", "when someone writes @your name in a chat"],
    ["chat", "Chat messages", "in sessions you take part in, and from one person to you"],
    ["security", "Security", "when too many wrong authenticator codes lock someone's codes out"],
    [
        "folders",
        "Folder requests",
        "when someone asks to start a session in a new folder here, or their project waits for you to trust it, or a session of yours needs renewing",
    ],
];

/**
 * This device's notifications: `info` from the server (null until it answers), whether they are `on`, why they cannot be
 * (`problem`), what went wrong as they were turned on (`failed`) or as `load` asked the server (`loadError`), and
 * `enable` and `disable`.
 */
export function useDeviceNotifications() {
    const [info, setInfo] = useState(null);
    const [subscription, setSubscription] = useState(undefined);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(null);
    const [loadError, setLoadError] = useState(null);
    const problem = blocker();

    const load = async () => {
        setLoadError(null);

        try {
            setInfo(await api("push"));
        } catch (error) {
            setLoadError(error.message);
        }
    };

    useEffect(() => {
        load();
        registerWorker()
            .then((registration) => registration?.pushManager.getSubscription() ?? null)
            .then(setSubscription, () => setSubscription(null));
    }, []);

    const enable = async () => {
        setBusy(true);
        setFailed(null);

        try {
            if ((await Notification.requestPermission()) !== "granted") {
                throw new Error("Notifications were not allowed.");
            }

            const registration = await registerWorker();

            if (!registration) {
                throw new Error("The service worker did not start.");
            }

            await navigator.serviceWorker.ready;
            let current = await registration.pushManager.getSubscription();

            // A subscription made for another server key cannot receive this server's pushes.
            if (current && !sameKey(current, info.publicKey)) {
                await current.unsubscribe();
                current = null;
            }

            current ??= await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: keyBytes(info.publicKey),
            });
            await api("push/subscribe", { subscription: current.toJSON() });
            const updated = await api("push");

            setSubscription(current);
            setInfo(updated);

            if (updated.endpoint !== current.endpoint) {
                throw new Error(
                    "This browser did not keep its notification sign-in. Turn notifications on again.",
                );
            }

            notify("info", "Notifications are on for this device.");
        } catch (error) {
            setFailed(
                isNetworkError(error) ? NETWORK_ERROR_MESSAGE : error?.message || String(error),
            );
        } finally {
            setBusy(false);
        }
    };

    const disable = () =>
        attempt(async () => {
            setBusy(true);

            try {
                const endpoint = subscription?.endpoint;

                await subscription?.unsubscribe();
                const result = await api("push/unsubscribe", { endpoint });

                setSubscription(null);
                setInfo({ ...info, devices: result.devices });
            } finally {
                setBusy(false);
            }
        });
    const on = Boolean(subscription && subscription.endpoint === info?.endpoint);
    const checking = !info || subscription === undefined;

    return {
        info,
        setInfo,
        checking,
        on,
        busy,
        failed,
        loadError,
        load,
        problem,
        enable,
        disable,
    };
}

/** In place of this device's switch, when the server did not say how it stands. */
export function NotificationsUnread({ error, onRetry }) {
    return html`<div class="error-box small" role="alert">
        Could not check notifications. ${error}${" "}
        <button type="button" class="link" onClick=${onRetry}>Retry</button>
    </div>`;
}

/** Notifications on this device: on or off, and what about. A page of the Settings view of Access (`access-sheet.js`). */
export function NotificationsPage() {
    const { info, setInfo, checking, on, busy, failed, loadError, load, problem, enable, disable } =
        useDeviceNotifications();
    const setPref = (key, value) =>
        attempt(async () => setInfo({ ...info, ...(await api("push/prefs", { [key]: value })) }));
    const test = () =>
        attempt(async () => {
            await api("push/test", {});
            notify("info", "Test notification sent.");
        });

    // Servers from before `kinds` show these two switches to the owner alone.
    const owner = isOwner(store.state.me);
    const kinds = info?.kinds ?? { security: owner, folders: owner ? "requests" : false };

    return html`
        ${problem && html`<div class="error-box small">${problem}</div>`}
        ${
            loadError
                ? html`<${NotificationsUnread} error=${loadError} onRetry=${load} />`
                : checking
                  ? html`<${Loader} label="Checking this device" />`
                  : html`<div class="sheet-list">
                    <div class="extension dialog-setting">
                        <div class="extension-main">
                            <div class="extension-title">This device</div>
                            ${
                                busy
                                    ? html`<div class="muted small" role="status">
                                          ${on ? "Turning off…" : "Turning on…"}
                                      </div>`
                                    : info.devices > 0 &&
                                      html`<div class="muted small">
                                          ${info.devices} of your devices ${info.devices === 1 ? "is" : "are"} subscribed
                                      </div>`
                            }
                        </div>
                        <div class="extension-actions">
                            <${Switch}
                                on=${on}
                                disabled=${busy || (!on && problem !== null)}
                                label="Notifications on this device"
                                onChange=${on ? disable : enable}
                            />
                        </div>
                    </div>
                </div>
                ${
                    failed &&
                    html`<div class="error-box small" role="alert" data-part="notifications-failed">
                        Could not turn on notifications for this device. ${failed}
                    </div>`
                }
                <div class="group-title">Notify me about</div>
                ${
                    !on &&
                    !(info.devices > 0) &&
                    html`<p class="muted small notify-kinds-idle">
                        Nothing is sent until a device has notifications on.
                    </p>`
                }
                <div class=${`sheet-list ${!on && !(info.devices > 0) ? "notify-kinds-off" : ""}`}>
                    ${KINDS.filter(([key, , , comes]) =>
                        key === "security"
                            ? kinds.security
                            : key === "folders"
                              ? kinds.folders !== false
                              : (comes?.() ?? true),
                    ).map(([key, title, hint]) => {
                        const renewals = key === "folders" && kinds.folders === "renewals";
                        const label = renewals ? "Session renewals" : title;
                        const detail = renewals
                            ? "when a session of yours needs renewing before its tasks pause"
                            : key === "approval" && featureOn("guard")
                              ? `${hint}; allow or deny a Lancet Guard one from the notification`
                              : hint;

                        return html`<div class="extension dialog-setting">
                            <div class="extension-main">
                                <div>${label}</div>
                                <div class="muted small">${detail}</div>
                            </div>
                            <div class="extension-actions">
                                <${Switch}
                                    on=${info.prefs[key]}
                                    label=${label}
                                    onChange=${() => setPref(key, !info.prefs[key])}
                                />
                            </div>
                        </div>`;
                    })}
                </div>
                ${
                    on &&
                    html`<button class="button wide" onClick=${test}>
                        Send a test notification
                    </button>`
                }`
        }`;
}
