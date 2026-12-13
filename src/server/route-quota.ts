/**
 * Quota bound to a route: what the last response of one exact model said about its limits, kept with the route that
 * request went on (where it went, and which credential it carried), so a read can tell whether the numbers are about the
 * route a new session would use now. `usage.ts` keeps one row for each provider for the owner's display, whatever model or
 * key a response came with; this store is what `LinkedSessionsApi.quota` reads.
 *
 * A route is never a secret: a credential is kept only as an HMAC with a key made at each start of the server, and the
 * store is in memory only. A restart, a sign-in, or a sign-out leaves nothing known.
 */
import { createHmac, randomBytes } from "node:crypto";
import { parseUsage, type UsageFacts, type UsageWindow, type WindowState } from "./usage.ts";

/** How many models' observations are kept, the oldest going first. */
const MAX_ENTRIES = 512;

/** The request headers that carry a credential. A `Bearer` prefix is not part of it. */
const CREDENTIAL_HEADERS = ["authorization", "x-api-key", "api-key", "x-goog-api-key"];

/** Where a request went and what it carried, with no secret in it. */
export type RouteBinding = {
    /** The request's origin and path, without its query. */
    target: string;
    /** The model's API format: the adapter, and so the header it puts the key in. */
    api: string;
    /** A subscription's sign-in, as an HMAC: its token is renewed, so it is no identity. */
    signIn?: string;
    /** Else each credential header it carried, by its lower-case name, with an HMAC of its value. */
    credentials: Record<string, string>;
};

/** What a session would send on now: computed from the model's resolved sign-in or key, without a request. */
export type RouteIdentity = {
    /** The model's base URL. */
    base: string;
    /** As `RouteBinding.api`. */
    api: string;
    /** As `RouteBinding.signIn`. */
    signIn?: string;
    /** The credential headers its configuration names, by lower-case name; they go as they are. */
    headers: Record<string, string>;
    /** Its key, which the adapter puts in a header of its own choosing. */
    key?: string;
};

export type RouteQuotaWindow = {
    /** Stable inside one provider: `5h`, `7d`, `primary`, `requests`. */
    id: string;
    label: string;
    /** Percent used, 0 to 100, rounded. Absent when the provider said only that the window is open. */
    usedPercent?: number;
    /** When the window resets, as epoch milliseconds on the server's clock. */
    resetAt?: number;
    state: WindowState;
    /** The model family the window applies to, when the provider scopes it (`sonnet`). */
    model?: string;
};

/** Why nothing bound to the route is known. */
export type RouteQuotaUnknown =
    "no-observation" | "not-reported" | "other-credential" | "reset-passed" | "not-observable";

export type RouteQuota = {
    /** The model the read is for, as `provider/modelId`. */
    model: string;
    /** When the read was made. */
    checkedAt: number;
    /** When the response that gave `windows` came. */
    observedAt?: number;
    /** Where the numbers come from: the limit headers of a response on this route. */
    source?: "response";
    windows: RouteQuotaWindow[];
    /** Set when `windows` is empty: why no numbers bound to this route are known. */
    unknown?: RouteQuotaUnknown;
    /**
     * The limit gate holds this model's requests (or all of its provider's): `until` is when it next lets one request
     * try (not a promise that the limit is gone then), and why in fixed words.
     */
    held?: { until: number; reason: string };
};

type Entry = {
    binding: RouteBinding;
    windows: UsageWindow[];
    at: number;
    /** A response came and said nothing about usage. */
    silent: boolean;
};

const keyOf = (provider: string, modelId: string) => `${provider}\u0000${modelId}`;

/** A URL as a request target: origin and path, no query or fragment, no trailing slash. */
function targetOf(url: string): string | undefined {
    try {
        const parsed = new URL(url);

        return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
    } catch {
        return undefined;
    }
}

const bearer = (value: string) => value.replace(/^Bearer\s+/i, "").trim();

export class RouteQuotaStore {
    readonly #secret = randomBytes(32);
    readonly #entries = new Map<string, Entry>();
    readonly #now: () => number;

    constructor(now: () => number = Date.now) {
        this.#now = now;
    }

    #tag(parts: readonly (string | number)[]): string {
        return createHmac("sha256", this.#secret).update(JSON.stringify(parts)).digest("hex");
    }

    /** A subscription's account: its provider and how many sign-ins and sign-outs it had when the request went. */
    #oauth(provider: string, epoch: number): string {
        return this.#tag(["oauth", provider, epoch]);
    }

    /** A credential value, without the header it is in: the same key compares equal wherever it goes. */
    #key(value: string): string {
        return this.#tag(["key", bearer(value)]);
    }

    /** The credential headers of `entries`, by lower-case name, each value as an HMAC. */
    #credentials(entries: Iterable<[string, string | null]>): Record<string, string> {
        const credentials: Record<string, string> = {};

        for (const [name, value] of entries) {
            const lower = name.toLowerCase();

            if (value !== null && CREDENTIAL_HEADERS.includes(lower) && bearer(value) !== "") {
                credentials[lower] = this.#key(value);
            }
        }

        return credentials;
    }

    /**
     * The route of a request about to go: `epoch` for a subscription (a sign-in's token is renewed, so it is no
     * identity), else the credential headers it carries. Undefined when its URL cannot be read.
     */
    binding(
        provider: string,
        api: string,
        url: string,
        headers: Headers,
        epoch: number | undefined,
    ): RouteBinding | undefined {
        const target = targetOf(url);

        if (target === undefined) {
            return undefined;
        }

        return epoch !== undefined
            ? { target, api, signIn: this.#oauth(provider, epoch), credentials: {} }
            : { target, api, credentials: this.#credentials(headers) };
    }

    /** The route a request for this model would go on now, from its resolved key or sign-in. */
    identity(
        provider: string,
        api: string,
        base: string,
        auth: { apiKey?: string; headers?: Record<string, string | null> } | undefined,
        epoch: number | undefined,
    ): RouteIdentity {
        if (epoch !== undefined) {
            return { base, api, signIn: this.#oauth(provider, epoch), headers: {} };
        }

        const key = auth?.apiKey;

        return {
            base,
            api,
            headers: this.#credentials(Object.entries(auth?.headers ?? {})),
            ...(key === undefined || bearer(key) === "" ? {} : { key: this.#key(key) }),
        };
    }

    /** A response to a request for `modelId` on `binding` came. A server error that says nothing counts for nothing. */
    record(
        provider: string,
        modelId: string,
        binding: RouteBinding,
        facts: UsageFacts,
        at: number = this.#now(),
    ): void {
        const windows = parseUsage(facts, at);
        const key = keyOf(provider, modelId);

        // A server error that says nothing says nothing about whether the route reports usage. Any other response with
        // no usage headers is the newest word: older numbers are not shown as if it had repeated them.
        if (windows.length === 0 && facts.status >= 500) {
            return;
        }

        this.#entries.delete(key);
        this.#entries.set(key, { binding, windows, at, silent: windows.length === 0 });

        while (this.#entries.size > MAX_ENTRIES) {
            this.#entries.delete(this.#entries.keys().next().value!);
        }
    }

    /** A sign-in or sign-out: what this provider's responses said was about another account. */
    forget(provider: string): void {
        for (const key of [...this.#entries.keys()]) {
            if (key.startsWith(`${provider}\u0000`)) {
                this.#entries.delete(key);
            }
        }
    }

    /** What is known of `modelId`'s quota on the route `identity`, now. */
    read(
        provider: string,
        modelId: string,
        identity: RouteIdentity,
    ): Pick<RouteQuota, "observedAt" | "source" | "windows" | "unknown"> {
        const entry = this.#entries.get(keyOf(provider, modelId));

        if (entry === undefined) {
            return { windows: [], unknown: "no-observation" };
        }

        if (!bound(entry.binding, identity)) {
            return { windows: [], unknown: "other-credential" };
        }

        if (entry.silent) {
            return { observedAt: entry.at, windows: [], unknown: "not-reported" };
        }

        const now = this.#now();
        // A window of another model family is not this model's: with none of its own, the response told nothing of it.
        const applicable = entry.windows.filter(
            (window) => window.model === undefined || modelId.includes(window.model),
        );

        if (applicable.length === 0) {
            return { observedAt: entry.at, windows: [], unknown: "not-reported" };
        }

        // One whose reset passed counts for nothing.
        const windows = applicable
            .filter((window) => window.resetAt === undefined || window.resetAt > now)
            .map(windowOf);

        return windows.length === 0
            ? { observedAt: entry.at, windows: [], unknown: "reset-passed" }
            : { observedAt: entry.at, source: "response", windows };
    }
}

/**
 * A request went to the model's base URL, through the same adapter, with exactly the credentials it would carry now.
 * Each header the configuration names carried its value, under that name. Besides those, the key, when one would go,
 * went in exactly one header, and nothing else went; with no key, nothing else went at all. The same adapter puts the
 * key in the same single header each time, so the request's whole map is the one a new request would send. Pocket
 * cannot learn that header's name without a request: what it cannot prove (an adapter whose header is also a
 * configured one, or one that sends the key twice) is never matched. One shared value is not enough either: a gateway
 * can take one key for itself and choose the account by another. When a request is not sure to match, it does not: no
 * numbers beat another account's.
 */
function bound(binding: RouteBinding, identity: RouteIdentity): boolean {
    const base = targetOf(identity.base);

    if (
        base === undefined ||
        binding.api !== identity.api ||
        (binding.target !== base && !binding.target.startsWith(`${base}/`))
    ) {
        return false;
    }

    if (binding.signIn !== undefined || identity.signIn !== undefined) {
        return binding.signIn === identity.signIn;
    }

    const configured = Object.entries(identity.headers);

    if (configured.some(([name, value]) => binding.credentials[name] !== value)) {
        return false;
    }

    // What went besides the configured headers: the adapter's own header with the key, once, and nothing else. A
    // second header with the key (a configured one since removed) is a map a new request would not send.
    const others = Object.entries(binding.credentials).filter(
        ([name]) => identity.headers[name] === undefined,
    );

    return identity.key === undefined
        ? others.length === 0
        : others.length === 1 && others[0]![1] === identity.key;
}

function windowOf(window: UsageWindow): RouteQuotaWindow {
    // Less than one percent left, but not none: 99 used, not 100.
    const used =
        window.left === undefined ? undefined : window.tiny === true ? 99 : 100 - window.left;

    return {
        id: window.id,
        label: window.label,
        ...(used === undefined ? {} : { usedPercent: used }),
        ...(window.resetAt === undefined ? {} : { resetAt: window.resetAt }),
        state: window.state,
        ...(window.model === undefined ? {} : { model: window.model }),
    };
}
