import { randomUUID } from "node:crypto";
import { createProvider } from "@earendil-works/pi-ai";
import type { AuthInteraction, LoginOptions } from "@earendil-works/pi-ai";
import { openAICodexResponsesApi } from "@earendil-works/pi-ai/api/openai-codex-responses.lazy";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

export const CODEX_PROVIDER = "openai-codex";
const CODEX_ACCOUNT_ID = /^openai-codex~[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

/** The existing sign-in keeps the provider ID. Additional sign-ins have their own durable IDs. */
export type ProviderAccount = { id: string; provider: typeof CODEX_PROVIDER; primary: boolean };

type PrimaryAuth = Pick<ModelRuntime, "isUsingOAuth">;

/**
 * Pi owns login, token renewal and storage. The extra account IDs belong to a private auth runtime, not the
 * runtime that advertises models. The original sign-in stays in Pi's usual auth.json and needs no migration.
 */
export class ProviderAccounts {
    readonly #primary: PrimaryAuth;
    readonly #extras: ModelRuntime;

    private constructor(primary: PrimaryAuth, extras: ModelRuntime) {
        this.#primary = primary;
        this.#extras = extras;
    }

    static async open(primary: PrimaryAuth, authPath: string): Promise<ProviderAccounts> {
        const extras = await ModelRuntime.create({
            authPath,
            modelsPath: null,
            refreshOnCreate: false,
        });

        return new ProviderAccounts(primary, extras);
    }

    /** List without reading or renewing tokens. The primary is always first when signed in with OAuth. */
    async list(): Promise<ProviderAccount[]> {
        const stored = await this.#extras.listCredentials();
        const primary = this.#primary.isUsingOAuth(CODEX_PROVIDER);
        const extras = stored
            .filter((entry) => entry.type === "oauth" && CODEX_ACCOUNT_ID.test(entry.providerId))
            .map((entry): ProviderAccount => ({
                id: entry.providerId,
                provider: CODEX_PROVIDER,
                primary: false,
            }));

        return primary
            ? [{ id: CODEX_PROVIDER, provider: CODEX_PROVIDER, primary }, ...extras]
            : extras;
    }

    async add(interaction: AuthInteraction, options?: LoginOptions): Promise<ProviderAccount> {
        const id = `${CODEX_PROVIDER}~${randomUUID()}`;

        this.#register(id);

        try {
            await this.#extras.login(id, "oauth", interaction, options);
        } finally {
            // Auth stays in Pi's credential store. Do not retain registered providers for cancelled logins.
            this.#extras.unregisterProvider(id);
        }

        return { id, provider: CODEX_PROVIDER, primary: false };
    }

    /** Resolve an extra sign-in without changing the provider/model the request records. */
    async token(id: string, signal?: AbortSignal): Promise<string | undefined> {
        if (!(await this.#hasExtra(id))) {
            return undefined;
        }

        this.#register(id);
        const resolved = await this.#extras.getAuth(id, signal === undefined ? {} : { signal });

        return resolved?.auth.apiKey;
    }

    async remove(id: string): Promise<boolean> {
        if (!(await this.#hasExtra(id))) {
            return false;
        }

        this.#register(id);
        await this.#extras.logout(id);
        this.#extras.unregisterProvider(id);

        return true;
    }

    async settle(): Promise<void> {
        await this.#extras.settleCredentialWrites();
    }

    async #hasExtra(id: string): Promise<boolean> {
        return (
            CODEX_ACCOUNT_ID.test(id) &&
            (await this.#extras.listCredentials()).some(
                (entry) => entry.providerId === id && entry.type === "oauth",
            )
        );
    }

    #register(id: string): void {
        if (this.#extras.getRegisteredNativeProvider(id) !== undefined) {
            return;
        }

        const codex = openaiCodexProvider();

        this.#extras.registerNativeProvider(
            createProvider({
                id,
                name: codex.name,
                ...(codex.baseUrl === undefined ? {} : { baseUrl: codex.baseUrl }),
                // No ambient/API-key fallback for a missing extra OAuth credential.
                auth: codex.auth.oauth === undefined ? {} : { oauth: codex.auth.oauth },
                api: openAICodexResponsesApi(),
                models: [],
            }),
        );
    }
}
