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

/** The request headers that carry a credential. Each is compared by its exact value on the wire. */
const CREDENTIAL_HEADERS = ["authorization", "x-api-key", "api-key", "x-goog-api-key"];

/**
 * The header each adapter that Pocket hears (`limit-gate.ts` `observable`) puts the key in, as pi-ai's adapters do. An
 * Anthropic sign-in token (`sk-ant-oat`) and Copilot go as a bearer token. Undefined for any other format: a read then
 * matches nothing, rather than guess.
 */
export function keyHeader(api: string, provider: string, key: string): string | undefined {
    switch (api) {
        case "anthropic-messages":
            return provider === "github-copilot" || key.includes("sk-ant-oat")
                ? "authorization"
                : "x-api-key";
        case "azure-openai-responses":
            return "api-key";
        case "openai-completions":
        case "openai-responses":
        case "openai-codex-responses":
        case "mistral-conversations":
        case "pi-messages":
            return "authorization";
        default:
            return undefined;
    }
}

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
    /**
     * The credential headers a new request would carry, by lower-case name, each value as an HMAC: the key in its
     * adapter's header, and over it the headers the configuration names (every adapter merges those last). Undefined
     * when the key's header is not known.
     */
    credentials?: Record<string, string>;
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

/**
 * What an adapter writes in its key header: a bearer token in `authorization` (the SDKs' and pi-ai's own form), the
 * bare key in any other.
 */
const wireValue = (header: string, key: string) =>
    header === "authorization" ? `Bearer ${key}` : key;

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

    /**
     * A credential header's value as it goes on the wire, with its name: a header's value is opaque to Pocket (a
     * gateway may give `K` and `Bearer K` to different accounts), so nothing of it is trimmed or taken away.
     */
    #value(name: string, value: string): string {
        return this.#tag(["header", name, value]);
    }

    /** The credential headers of `entries`, by lower-case name, each value as an HMAC. */
    #credentials(entries: Iterable<[string, string | null]>): Record<string, string> {
        const credentials: Record<string, string> = {};

        for (const [name, value] of entries) {
            const lower = name.toLowerCase();

            if (value !== null && CREDENTIAL_HEADERS.includes(lower)) {
                credentials[lower] = this.#value(lower, value);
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
            return { base, api, signIn: this.#oauth(provider, epoch), credentials: {} };
        }

        const key = auth?.apiKey;
        const configured = this.#credentials(Object.entries(auth?.headers ?? {}));

        // No key: the adapter adds no header of its own (pi-ai's adapters then need the configured ones).
        if (key === undefined || key === "") {
            return { base, api, credentials: configured };
        }

        const header = keyHeader(api, provider, key);

        return header === undefined
            ? { base, api }
            : {
                  base,
                  api,
                  credentials: {
                      [header]: this.#value(header, wireValue(header, key)),
                      ...configured,
                  },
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
 * A request went to the model's base URL, through the same adapter, with exactly the credential headers a new request
 * would carry: the same names, each with the same value, and no other. One shared value is not enough: a gateway can
 * take one key for itself and choose the account by another. When the headers a new request would carry are not
 * known, nothing matches: no numbers beat another account's.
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

    const expected = identity.credentials;

    if (expected === undefined) {
        return false;
    }

    const sent = Object.entries(binding.credentials);

    return (
        sent.length === Object.keys(expected).length &&
        sent.every(([name, value]) => expected[name] === value)
    );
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
