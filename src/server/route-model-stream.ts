/**
 * `ConversationWebRequest.streamModel`: one model call from a conversation route, streamed as text, for the person who
 * asked. No tools and no transcript: a module's own short reply, such as a voice call's spoken answer. It runs on the
 * source's own model, or on one the owner allows for subagents and linked sessions (`config.subagentModels`), never on
 * another model nobody chose. The person must be able to steer the source and have the wheel, and their spend limit
 * and the session's must allow more work. What it costs counts as the source's spend, paid by that person.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
    AssistantMessage,
    AssistantMessageEvent,
    Message,
    ModelThinkingLevel,
} from "@earendil-works/pi-ai";
import { type ConversationId, ProviderDoc } from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import { describe, HttpError } from "./errors.ts";
import type { ExtensionRequest } from "./extension-request.ts";
import { noWait } from "./limit-gate.ts";
import { isThinkingLevel, levelFor, resolveModel } from "./models.ts";

/** The most messages, and the most characters in all of them with the system prompt, that one call takes. */
export const STREAM_MAX_MESSAGES = 200;
export const STREAM_MAX_CHARS = 200_000;
/** The most output tokens a call asks for, and what it asks for without `maxTokens`. */
export const STREAM_MAX_TOKENS = 8192;
const STREAM_DEFAULT_TOKENS = 1024;

export interface ModelStreamRequest {
    messages: readonly { role: "user" | "assistant"; text: string }[];
    system?: string;
    model?: string;
    thinking?: ModelThinkingLevel;
    maxTokens?: number;
}

export interface ModelStreamResult {
    text: string;
    model: string;
    stopReason: "stop" | "length" | "error" | "aborted";
    error?: string;
}

export interface ModelStream extends AsyncIterable<string> {
    /** The model that answers, as provider/modelId. */
    readonly model: string;
    /** How the call ended, with its whole text. It does not reject: an error is `stopReason: "error"`. */
    readonly done: Promise<ModelStreamResult>;
}

const context = BACKGROUND_CONTEXT;

/**
 * What the calls running now hold, by app: `person:<id>` for whoever pays, and `family:<id>` for the top session of the
 * source's linked family (`Spend.teamRoot`). Spend is counted when a call ends, so calls side by side could each pass a
 * limit check and together go far past it. With one call at a time for each person and each family, a person's limit,
 * a session's, and a team's are each passed by one call at most (`STREAM_MAX_TOKENS`), as by a run of a message.
 */
const running = new WeakMap<PocketApp, Set<string>>();

/** The request, checked: a 400 that says what is wrong, before anything is asked of anyone. */
function checked(request: ModelStreamRequest): ModelStreamRequest {
    if (typeof request !== "object" || request === null || !Array.isArray(request.messages)) {
        throw new HttpError(400, "streamModel: give it { messages: [{ role, text }] }.");
    }

    if (request.messages.length === 0 || request.messages.length > STREAM_MAX_MESSAGES) {
        throw new HttpError(400, `streamModel: give it 1 to ${STREAM_MAX_MESSAGES} messages.`);
    }

    let chars = 0;

    for (const message of request.messages) {
        if (
            typeof message !== "object" ||
            message === null ||
            (message.role !== "user" && message.role !== "assistant") ||
            typeof message.text !== "string"
        ) {
            throw new HttpError(
                400,
                'streamModel: each message is { role: "user" | "assistant", text }.',
            );
        }

        chars += message.text.length;
    }

    if (request.messages.at(-1)!.role !== "user") {
        throw new HttpError(400, "streamModel: the last message must be the user's.");
    }

    if (request.system !== undefined && typeof request.system !== "string") {
        throw new HttpError(400, "streamModel: system is text.");
    }

    chars += request.system?.length ?? 0;

    if (chars > STREAM_MAX_CHARS) {
        throw new HttpError(
            400,
            `streamModel: the messages and system prompt are up to ${STREAM_MAX_CHARS} characters.`,
        );
    }

    if (request.model !== undefined && typeof request.model !== "string") {
        throw new HttpError(400, "streamModel: model is provider/modelId.");
    }

    if (request.thinking !== undefined && !isThinkingLevel(request.thinking)) {
        throw new HttpError(400, "streamModel: thinking is a thinking level.");
    }

    if (
        request.maxTokens !== undefined &&
        (!Number.isSafeInteger(request.maxTokens) ||
            request.maxTokens < 1 ||
            request.maxTokens > STREAM_MAX_TOKENS)
    ) {
        throw new HttpError(400, `streamModel: maxTokens is 1 to ${STREAM_MAX_TOKENS}.`);
    }

    return request;
}

/** The model the call may use: the source's own, or one on the owner's list. Anything else is refused. */
function chosenModel(app: PocketApp, source: string | undefined, named: string | undefined) {
    const listed = app.config.subagentModels;
    const spec = named?.trim() || source;

    if (spec === undefined) {
        throw new HttpError(409, "This session has no model, and none was named.");
    }

    if (spec !== source && !listed.includes(spec)) {
        throw new HttpError(
            403,
            listed.length === 0
                ? `The model ${spec} is not allowed here: the owner allows only the session's own model.`
                : `The model ${spec} is not allowed here: the owner allows the session's model and ${listed.join(", ")}.`,
        );
    }

    let ref;

    try {
        ref = resolveModel(app.models, spec, app.signInNeeded);
    } catch (error) {
        throw new HttpError(409, describe(error));
    }

    return app.models.getModel(ref.provider, ref.modelId)!;
}

/** A queue of text deltas that one reader takes: what came before it reads is kept. */
function deltaQueue() {
    const waiting: string[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    let read = false;

    return {
        push(delta: string) {
            waiting.push(delta);
            wake?.();
        },
        end() {
            ended = true;
            wake?.();
        },
        async *iterate(): AsyncGenerator<string> {
            if (read) {
                throw new Error("streamModel: a stream can be read once.");
            }

            read = true;

            for (;;) {
                if (waiting.length > 0) {
                    yield waiting.shift()!;
                    continue;
                }

                if (ended) {
                    return;
                }

                await new Promise<void>((resolve) => (wake = resolve));
                wake = undefined;
            }
        },
    };
}

/**
 * Check and start one model call for `scope`'s person in `source`. It resolves once the call is allowed and started,
 * while the route's handler still runs: what it streams after that needs nothing of the request, so a handler can
 * return it as a `Response`. A refusal rejects with its status and words. `signal` (the browser went away) stops it.
 */
export async function streamModel(
    app: PocketApp,
    source: ConversationId,
    scope: ExtensionRequest,
    signal: AbortSignal,
    request: ModelStreamRequest,
): Promise<ModelStream> {
    const asked = checked(request);

    // The person must steer here, with the wheel, as for a message of theirs; and may spend more.
    const user = await app.harness.commit((tx) => scope.authorize(tx, true), scope.context);

    // And the session's approval is live, or renewed now, as for a message (`Commands.submit`).
    await app.requireDriver(source, user);
    app.spend.check(user, source);

    const agent = await app.agentState(source);
    const sessionId =
        (await app.harness.snapshot(ProviderDoc, source, context))?.sessionId ??
        (await app.harness.commit(
            async (tx) => (await tx.doc(ProviderDoc, source)).sessionId,
            context,
        ));
    // From here to the call nothing waits: the model is checked against the owner's list as it is now.
    const own = agent?.model && `${agent.model.provider}/${agent.model.modelId}`;
    const picked = chosenModel(app, own, asked.model);
    const name = `${picked.provider}/${picked.id}`;
    const thinking = levelFor(picked, asked.thinking ?? "off");
    // A value an extension hides (`host.hide`) never goes to the model, as in a message.
    const hide = (text: string) => app.hidden.replace(text, source);
    const messages: Message[] = asked.messages.map((message) =>
        message.role === "user"
            ? { role: "user", content: hide(message.text), timestamp: Date.now() }
            : ({
                  role: "assistant",
                  content: [{ type: "text", text: hide(message.text) }],
                  api: picked.api,
                  provider: picked.provider,
                  model: picked.id,
                  usage: {
                      input: 0,
                      output: 0,
                      cacheRead: 0,
                      cacheWrite: 0,
                      totalTokens: 0,
                      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                  },
                  stopReason: "stop",
                  timestamp: Date.now(),
              } satisfies AssistantMessage),
    );

    // Last, as close to the call as can be: the person may have lost the session, the wheel, or its approval while
    // this waited. `recheck` reads nothing and waits for nothing.
    app.recheck(source, scope.current());
    app.spend.check(user, source);

    const calls = running.get(app) ?? new Set<string>();
    const keys = [`person:${user.id}`, `family:${String(app.spend.teamRoot(app.rootOf(source)))}`];

    if (keys.some((key) => calls.has(key))) {
        throw new HttpError(
            429,
            "streamModel: one call at a time for a person, and in a session and the sessions it started. Wait for the last one to end.",
        );
    }

    keys.forEach((key) => calls.add(key));
    running.set(app, calls);

    const release = () => keys.forEach((key) => calls.delete(key));

    // Nothing waits from here to the loop below, which lets the next call in when this one is counted.
    let stream: ReturnType<typeof app.models.streamSimple>;

    try {
        stream = app.models.streamSimple(
            picked,
            {
                ...(asked.system === undefined ? {} : { systemPrompt: hide(asked.system) }),
                messages,
            },
            // A spoken reply is never worth a wait for a limit.
            noWait({
                maxTokens: Math.min(
                    asked.maxTokens ?? STREAM_DEFAULT_TOKENS,
                    picked.maxTokens || STREAM_MAX_TOKENS,
                ),
                sessionId,
                signal,
                ...(thinking === "off" ? {} : { reasoning: thinking }),
            }),
        );
    } catch (error) {
        release();

        throw error;
    }

    const queue = deltaQueue();
    const payer = user.id;

    const done = (async (): Promise<ModelStreamResult> => {
        let final: AssistantMessage | undefined;

        try {
            for await (const event of stream as AsyncIterable<AssistantMessageEvent>) {
                if (event.type === "text_delta") {
                    queue.push(event.delta);
                } else if (event.type === "done") {
                    final = event.message;
                } else if (event.type === "error") {
                    final = event.error;
                }
            }

            final ??= await stream.result();
        } catch (error) {
            release();
            // What went wrong inside is for the server's log; the route gets a plain line.
            app.log(`streamModel for session ${String(source)}: ${describe(error)}`);

            return { text: "", model: name, stopReason: "error", error: "The model call failed" };
        } finally {
            queue.end();
        }

        try {
            await app.spend.recordModelUsage(source, payer, final);
        } catch (error) {
            app.log(`streamModel usage for session ${String(source)}: ${describe(error)}`);
        } finally {
            // Its spend is counted: the next call's check sees it.
            release();
        }

        const text = final.content
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join("");
        const stopReason =
            final.stopReason === "length"
                ? "length"
                : final.stopReason === "aborted" || signal.aborted
                  ? "aborted"
                  : final.stopReason === "error"
                    ? "error"
                    : "stop";

        return {
            text,
            model: name,
            stopReason,
            // The provider's words, as the session's transcript shows them to the same people, with hidden values hidden.
            ...(final.errorMessage === undefined ? {} : { error: hide(final.errorMessage) }),
        };
    })();

    return {
        model: name,
        done,
        [Symbol.asyncIterator]: () => queue.iterate(),
    };
}
