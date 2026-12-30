/**
 * Push notifications: who hears about what, and when. Pi finished, Pi needs approval, mentions, and chat messages go
 * to the people who take part in a session, unless they are looking at it or turned that kind off.
 * Each goes through Web Push to their subscribed devices, and over the live connection to their
 * embedders (`notifyEmbedders`).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import type { User } from "./config.ts";
import { AuthorsDoc, ChatDoc, type DirectMessage, type ProjectChatMessage } from "./docs.ts";
import { describe } from "./errors.ts";
import { entryText, projectEntry, snippet } from "./projection.ts";
import { span, type WaitView } from "./limit-gate.ts";
import { controlsFor } from "./surfaces/bindings.ts";
import type { Surface } from "./surfaces/types.ts";
import {
    clip,
    DEFAULT_PREFS,
    MAX_TITLE,
    type EmbedderMessage,
    type PushMessage,
    type PushPrefs,
} from "./push.ts";
import type { Lockout } from "./approval-methods.ts";
import type { FolderRequestView } from "./folder-requests.ts";
import type { TrustRequestView } from "./trust-requests.ts";

const context = BACKGROUND_CONTEXT;

/** How long a run must stay finished before "Pi finished" is pushed: a queued follow-up often starts right away. */
const DONE_DELAY_MS = 3000;
/**
 * A call is offered for allowing from a notification only when all of it shows there, collapsed: one short line. A
 * longer one could hide its risky part below the fold; it opens the app instead. Denying is always offered.
 */
const MAX_NOTIFIED_CALL = 120;
/** Characters that break a line, are invisible, or reorder text: a call with any of them may not read as it runs. */
const DISGUISING = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export class Alerts {
    readonly #app: PocketApp;
    readonly #doneTimers = new Map<ConversationId, NodeJS.Timeout>();
    /** How many runs began in each conversation: a notice checks it is still for the run it was made for. */
    readonly #runsStarted = new Map<ConversationId, number>();
    /** Approvals already announced, so each one is pushed once. */
    #approvalIds = new Set<string>();
    /** Cards already announced, by conversation and id. */
    readonly #surfaceIds = new Set<string>();

    constructor(app: PocketApp) {
        this.#app = app;
    }

    /**
     * `message` as it leaves this server: once the server has a name (`ConfigStore.serverName`), its title ends with
     * " · NAME", so a phone that gets notifications from several servers shows which one sent it. Unchanged while the
     * server is not named. A long title is cut to make room (`MAX_TITLE`); the name is not, since a cut name says
     * nothing. Every notification goes through here, for push services and embedders alike.
     */
    named<T extends Omit<PushMessage, "approval">>(message: T): T {
        const name = this.#app.config.serverName;

        if (name === undefined) {
            return message;
        }

        const suffix = ` · ${name}`;

        return { ...message, title: clip(message.title, MAX_TITLE - suffix.length) + suffix };
    }

    #wantsPush(userId: string, id: ConversationId, kind: keyof PushPrefs): boolean {
        const app = this.#app;
        const user = app.config.userById(userId);

        return (
            user !== undefined &&
            app.canSee(user, id) &&
            (app.pushStore?.prefs(userId) ?? DEFAULT_PREFS)[kind] &&
            !app.watching(userId, id)
        );
    }

    /**
     * Push to one person about a conversation, unless they cannot see it, turned that kind off, or
     * are looking at it. `call` is an approval's whole call, for embedders, which show it as
     * their settings say.
     */
    async push(
        userId: string,
        id: ConversationId,
        kind: keyof PushPrefs,
        message: PushMessage,
        urgency: "normal" | "high" = "normal",
        call?: { text: string; may: boolean },
    ): Promise<void> {
        const app = this.#app;
        const store = app.pushStore;

        if (!this.#wantsPush(userId, id, kind)) {
            return;
        }

        const named = this.named(message);
        const { approval, ...rest } = named;
        const embedded: EmbedderMessage = { ...rest, urgency };

        if (approval !== undefined) {
            embedded.approval = {
                ...approval,
                may: call?.may ?? approval.allow,
                call: call?.text ?? message.body,
            };
        }

        app.notifyEmbedders(userId, embedded, id);

        if (store === undefined || store.subscriptions(userId).length === 0) {
            return;
        }

        // Push services want a real contact; Apple rejects placeholders. A tunnel's https address will do.
        const subject = app.access?.url?.startsWith("https://") ? app.access.url : undefined;

        await store.notify(userId, named, {
            urgency,
            ...(subject === undefined ? {} : { subject }),
        });
    }

    /**
     * Too many wrong codes locked out someone's authenticator (`approval-methods.ts`). The owner hears about everyone;
     * a manager hears only about people they may manage. It names the person, not what they asked for.
     */
    lockout(lockout: Lockout): void {
        const app = this.#app;
        const person = app.config.userById(lockout.person);
        const users = app.config.users;
        const owner = app.config.owner;
        const store = app.pushStore;
        const time = span(lockout.until - app.now());
        const again =
            lockout.count > 1
                ? ` This is lockout ${String(lockout.count)} today: each one lasts longer.`
                : "";
        // Push services want a real contact; Apple rejects placeholders. A tunnel's https address will do.
        const subject = app.access?.url?.startsWith("https://") ? app.access.url : undefined;

        for (const recipient of users) {
            if (
                recipient.id !== owner?.id &&
                (app.policy.isOwner(recipient) ||
                    person === undefined ||
                    !app.policy.managesPeople(recipient) ||
                    !app.policy.mayManagePerson(recipient, person))
            ) {
                continue;
            }

            const self = recipient.id === lockout.person;
            const who = self ? "You" : (person?.name ?? "Someone");
            const whose = self ? "your" : "their";
            const body = `${who} entered 5 wrong authenticator codes. Codes for ${whose} account are refused for ${time}.${again}`;

            if (recipient.id === owner?.id) {
                app.ownerNotice("warning", body);
            } else {
                app.noticeTo(recipient.id, "warning", body);
            }

            if (!(store?.prefs(recipient.id) ?? DEFAULT_PREFS).security) {
                continue;
            }

            const message = this.named({
                title: "Authenticator codes locked out",
                body,
                url: "/",
                tag: `lockout-${lockout.person}`,
            });

            app.notifyEmbedders(recipient.id, { ...message, urgency: "high" });
            void store
                ?.notify(recipient.id, message, {
                    urgency: "high",
                    ...(subject === undefined ? {} : { subject }),
                })
                .catch((error: unknown) => app.log(`push failed: ${describe(error)}`));
        }
    }

    /**
     * `from` wrote to `to` in their chat with one person (`direct.ts`): `to` hears it as a push, unless they were
     * removed, turned chat off, or have a tab in view, where the message arrives anyway. No session: it opens People.
     */
    direct(from: User, to: User, message: DirectMessage): void {
        const app = this.#app;
        const store = app.pushStore;

        if (
            !app.policy.mayMessage(to, from) ||
            !(store?.prefs(to.id) ?? DEFAULT_PREFS).chat ||
            app.looking(to.id)
        ) {
            return;
        }

        const push = {
            title: `${from.name} · Chat`,
            body: snippet(message.text, 400),
            url: `/?direct=${from.id}`,
            tag: `direct-${from.id}`,
        } satisfies PushMessage;

        this.#peoplePush(to.id, push);
    }

    /** A project mention for a person who is not looking at the folder, as checked by ProjectChat. */
    project(to: User, key: string, message: ProjectChatMessage): void {
        if (!(this.#app.pushStore?.prefs(to.id) ?? DEFAULT_PREFS).mention) {
            return;
        }

        this.#peoplePush(to.id, {
            title: `${message.name} · Project chat`,
            body: snippet(message.text, 400),
            url: "/",
            tag: `project-chat-${key}`,
        });
    }

    #peoplePush(userId: string, push: Omit<PushMessage, "approval">): void {
        const app = this.#app;

        const named = this.named(push);

        app.notifyEmbedders(userId, { ...named, urgency: "normal" });

        // Push services want a real contact; Apple rejects placeholders. A tunnel's https address will do.
        const subject = app.access?.url?.startsWith("https://") ? app.access.url : undefined;

        void app.pushStore
            ?.notify(userId, named, {
                urgency: "normal",
                ...(subject === undefined ? {} : { subject }),
            })
            .catch((error: unknown) => app.log(`push failed: ${describe(error)}`));
    }

    /**
     * Someone asks for a session's approval (`folder-requests.ts`): to start one, or to renew a locked one. Everyone in
     * charge of its computer (`inCharge`, from `access.ts` `inChargePeople`: the owner here, a runner's linker there,
     * and whoever manages it) hears at once, in their open tabs (where they allow or deny it) and as a push. Not for
     * their own requests. `where` names a runner.
     */
    folderRequest(
        request: Pick<FolderRequestView, "id" | "person" | "name" | "folder"> &
            Partial<Pick<FolderRequestView, "kind" | "title" | "session">>,
        inCharge: readonly string[],
        where?: string,
    ): void {
        const place = `${request.folder}${where === undefined ? "" : ` on ${where}`}`;

        for (const person of new Set(inCharge)) {
            if (person === request.person) {
                continue;
            }

            this.#pushFolders(
                person,
                {
                    title: request.kind === "renew" ? "Renew a session" : "New session",
                    body:
                        request.kind === "renew"
                            ? `${request.name} asks to go on in “${request.title ?? "a session"}” (${place}).`
                            : `${request.name} asks to start a session in ${place}.`,
                    url: "/",
                    tag: `folder-${request.id}`,
                },
                request.session === undefined
                    ? undefined
                    : (Number(request.session) as ConversationId),
            );
        }
    }

    /**
     * A project waits for a trust decision in someone's session (`trust-requests.ts`): everyone in charge of its
     * computer (`inCharge`, from `access.ts` `inChargePeople`) hears once, in their open tabs (a card that opens the
     * session) and as a push. Not who asked. `where` names a runner.
     */
    trustRequest(
        request: Pick<TrustRequestView, "id" | "person" | "name" | "folder" | "session" | "title">,
        inCharge: readonly string[],
        where?: string,
    ): void {
        for (const person of new Set(inCharge)) {
            if (person === request.person) {
                continue;
            }

            this.#pushFolders(
                person,
                {
                    title: "Trust a project",
                    body: `${request.name}'s session “${request.title}” waits for you to trust ${request.folder}${where === undefined ? "" : ` on ${where}`}.`,
                    url: `/s/${request.session}`,
                    tag: `trust-${request.id}`,
                },
                Number(request.session) as ConversationId,
            );
        }
    }

    /**
     * Session `title`'s approval ended while its tasks run on ("Tasks expire with the session"): its starter and who is in
     * charge hear each day of its week of grace, until it is renewed or its tasks pause. `days` are left.
     */
    tasksEnding(people: readonly string[], session: string, title: string, days: number): void {
        for (const person of new Set(people)) {
            this.#pushFolders(
                person,
                {
                    title: "Renew a session",
                    body:
                        days > 0
                            ? `“${title}” needs renewing: its tasks pause in ${days} day${days === 1 ? "" : "s"}.`
                            : `“${title}” was not renewed: its tasks paused until it is.`,
                    url: `/s/${session}`,
                    tag: `tasks-${session}`,
                },
                Number(session) as ConversationId,
            );
        }
    }

    /** A push to `person` for approvals, while they allow them (`folders` pref), and to their embedding apps. */
    #pushFolders(
        person: string,
        message: Omit<PushMessage, "approval">,
        conversationId?: ConversationId,
    ): void {
        const app = this.#app;
        const store = app.pushStore;

        if (!(store?.prefs(person) ?? DEFAULT_PREFS).folders) {
            return;
        }

        const named = this.named(message);

        app.notifyEmbedders(person, { ...named, urgency: "high" }, conversationId);

        // Push services want a real contact; Apple rejects placeholders. A tunnel's https address will do.
        const subject = app.access?.url?.startsWith("https://") ? app.access.url : undefined;

        void store
            ?.notify(person, named, {
                urgency: "high",
                ...(subject === undefined ? {} : { subject }),
            })
            .catch((error: unknown) => app.log(`push failed: ${describe(error)}`));
    }

    /**
     * A run started or ended. "Pi finished" goes out once it has stayed finished for a moment. `failure`: the run failed
     * with this line (`app.ts` `failureText`), also when no answer of Pi's says so, as when its compaction failed.
     */
    runChanged(id: ConversationId, busy: boolean, failure?: string, aborted = false): void {
        clearTimeout(this.#doneTimers.get(id));
        this.#doneTimers.delete(id);

        // A run that started is a new one: a "finished" notice still waiting on its outcome label is for the one before.
        if (busy) {
            this.#runsStarted.set(id, (this.#runsStarted.get(id) ?? 0) + 1);
        }

        if (busy || this.#app.sessionMeta(id) === undefined || this.#quiet()) {
            return;
        }

        const timer = setTimeout(() => {
            this.#doneTimers.delete(id);
            void this.#pushDone(id, aborted, failure).catch((error: unknown) =>
                this.#app.log(`push failed: ${describe(error)}`),
            );
        }, DONE_DELAY_MS);

        timer.unref();
        this.#doneTimers.set(id, timer);
    }

    async #pushDone(id: ConversationId, aborted: boolean, failure?: string): Promise<void> {
        const app = this.#app;
        const run = this.#runsStarted.get(id) ?? 0;

        if (app.isBusy(id)) {
            return;
        }

        const conversation = await app.harness.conversation(id, context);

        if (conversation === undefined) {
            return;
        }

        const page = await conversation.entries({}, 12, undefined, context);
        const last = page.items
            .map((entry) => projectEntry(entry))
            .find((entry) => entry?.kind === "assistant");

        // A run that failed before any answer (its compaction failed, its model is gone) leaves the last answer as it
        // was: the failure says what happened, not that answer.
        if (
            failure === undefined &&
            (last?.kind !== "assistant" || last.stopReason === "aborted")
        ) {
            return;
        }

        const title = await app.conversationTitle(id);
        const failed = failure !== undefined || last?.stopReason === "error";
        const answer = last?.kind === "assistant" ? last : undefined;
        // PiP's answers open its panel, over whatever the app shows, rather than a session.
        const pip = app.sessionMeta(id)?.pip !== undefined;
        const recipients: string[] = [];

        for (const userId of await this.participants(id)) {
            // Their PiP follows this run and tells them what came of it: one notification, not two.
            if (!pip && (await app.pip.reportsOn(id, userId).catch(() => false))) {
                continue;
            }

            recipients.push(userId);
        }

        const outcome =
            !failed &&
            !aborted &&
            answer?.error === undefined &&
            answer?.stopReason === "stop" &&
            recipients.some(
                (userId) =>
                    this.#wantsPush(userId, id, "done") &&
                    (app.hasEmbedders(userId) ||
                        (app.pushStore?.subscriptions(userId).length ?? 0) > 0),
            )
                ? await app.classifyRunOutcome(
                      id,
                      answer.id,
                      answer.blocks
                          .flatMap((block) => (block.type === "text" ? [block.text] : []))
                          .join("\n"),
                  )
                : undefined;

        // The classifier took time: a run that began meanwhile (and maybe ended) is not the one this notice is for.
        if (app.isBusy(id) || (this.#runsStarted.get(id) ?? 0) !== run) {
            return;
        }

        const message: PushMessage = {
            title: pip
                ? outcome === undefined
                    ? title
                    : `${outcome} · ${title}`
                : failed
                  ? `Pi stopped with an error · ${title}`
                  : `${outcome ?? "Pi finished"} · ${title}`,
            body: snippet(
                failure ??
                    (failed
                        ? (answer?.error ?? "The model request failed.")
                        : (answer === undefined ? "" : entryText(answer)) || "Done."),
                400,
            ),
            url: pip ? "/?pip=1" : `/s/${String(id)}`,
            tag: `done-${String(id)}`,
        };

        for (const userId of recipients) {
            // A failure waits for a person: it goes out at once, also to a phone that saves its battery.
            void this.push(userId, id, "done", message, failed ? "high" : "normal");
        }
    }

    /**
     * A run began a long wait before a retry: one push to the people in its session, who may
     * want to come back at the time, or stop it. When the run ends, "Pi finished" goes as always.
     */
    limitWait(conversationId: number, view: WaitView): void {
        const app = this.#app;
        const id = conversationId as unknown as ConversationId;
        const root = app.rootOf(id);

        if (this.#quiet() || app.sessionMeta(root) === undefined) {
            return;
        }

        void (async () => {
            const title = await app.conversationTitle(root);
            const who = app.sessionMeta(root)?.pip === undefined ? "" : "PiP: ";
            const message: PushMessage = {
                title: `Waiting to retry · ${who}${title}`,
                body: snippet(
                    `${view.reason}. Pi tries again in ${span(view.until - Date.now())} and goes on by itself. Open the session to try now or stop.`,
                    400,
                ),
                url: app.sessionMeta(root)?.pip === undefined ? `/s/${String(root)}` : "/?pip=1",
                tag: `limit-${String(root)}`,
            };

            for (const userId of await this.participants(root)) {
                const user = app.config.userById(userId);

                if (user !== undefined && app.policy.prompts(user)) {
                    void this.push(userId, root, "limit", message);
                }
            }
        })().catch((error: unknown) => app.log(`push failed: ${describe(error)}`));
    }

    /**
     * Work passed a hard limit: a notice in the tabs of everyone in charge of the session's computer, and one push to
     * each; they decide what follows. That is the owner on this server and a runner's linker on a runner, and whoever
     * manages it (`access.ts` `inChargePeopleOf`): the owner does not see a session on a runner someone else linked, so
     * they are not told of it.
     */
    ownerAlert(conversationId: ConversationId, title: string, body: string): void {
        const app = this.#app;
        const root = app.rootOf(conversationId);
        const people = app.policy.inChargePeopleOf(String(root));

        for (const person of people) {
            app.noticeTo(person, "warning", `${title}: ${body}`, root);
        }

        if (this.#quiet() || app.sessionMeta(root) === undefined || people.length === 0) {
            return;
        }

        void (async () => {
            const message: PushMessage = {
                title: `${title} · ${await app.conversationTitle(root)}`,
                body: snippet(body, 400),
                url: `/s/${String(root)}`,
                tag: `stalled-${String(root)}`,
            };

            await Promise.all(people.map((person) => this.push(person, root, "stalled", message)));
        })().catch((error: unknown) => app.log(`push failed: ${describe(error)}`));
    }

    /** New approvals go out to everyone in the session who can answer them. */
    announceApprovals(): void {
        const app = this.#app;
        const pending = app.approvals.all();
        const fresh = pending.filter((approval) => !this.#approvalIds.has(approval.id));

        this.#approvalIds = new Set(pending.map((approval) => approval.id));

        if (this.#quiet()) {
            return;
        }

        for (const approval of fresh) {
            void (async () => {
                const root = app.rootOf(approval.conversationId);
                const title = await app.conversationTitle(root);
                const call = `${approval.tool}: ${approval.subject}`;
                const shown =
                    !DISGUISING.test(approval.subject) && call.length <= MAX_NOTIFIED_CALL;
                let people = await this.participants(root);

                if (people.size === 0) {
                    people = new Set(app.config.users.map((each) => each.id));
                }

                // A command someone typed: everyone in charge of the computer allows it, here or not (`access.ts`
                // `inChargePeopleOf`); its person knows.
                const typist =
                    approval.typedBy === undefined
                        ? undefined
                        : (app.config.userById(approval.typedBy)?.name ?? "Someone");

                if (approval.typedBy !== undefined) {
                    people = new Set([...people, ...app.policy.inChargePeopleOf(String(root))]);
                    people.delete(approval.typedBy);
                }

                for (const userId of people) {
                    const user = app.config.userById(userId);

                    if (
                        user === undefined ||
                        !app.policy.prompts(user) ||
                        (approval.ownerOnly && !app.policy.isOwner(user))
                    ) {
                        continue;
                    }

                    // An ask goes to the person who answers it, and is answered in the app: its fields need typing.
                    if (approval.form !== undefined) {
                        if (app.cannotAllow(user, approval) === undefined) {
                            void this.push(
                                userId,
                                approval.conversationId,
                                "approval",
                                {
                                    title: `Pi asks you · ${title}`,
                                    body: snippet(
                                        !approval.form.fields.some((field) => field.choices)
                                            ? approval.form.title
                                            : `${approval.form.title}: ${approval.reason}`,
                                        400,
                                    ),
                                    url: `/s/${String(approval.conversationId)}`,
                                    tag: `approval-${approval.id}`,
                                },
                                "high",
                            );
                        }

                        continue;
                    }

                    const may = app.cannotAllow(user, approval) === undefined;
                    const message: PushMessage = {
                        title:
                            typist === undefined
                                ? `Pi needs approval · ${title}`
                                : `${typist}'s command needs approval · ${title}`,
                        body: snippet(call, 400),
                        url: `/s/${String(approval.conversationId)}`,
                        tag: `approval-${approval.id}`,
                        approval: { id: approval.id, allow: shown && may },
                    };

                    void this.push(userId, approval.conversationId, "approval", message, "high", {
                        text: call,
                        may,
                    });
                }
            })().catch((error: unknown) => app.log(`push failed: ${describe(error)}`));
        }
    }

    /**
     * A card Pi shows and waits for (`surfaces/`): it goes to the people in the session who can act on at least one
     * control (a viewer only when the card says `anyone`). Its title is all the notification says, never its values. Each
     * card is announced once; one older than two minutes was shown before this server started, or long ago.
     */
    announceSurfaces(id: ConversationId, items: Record<string, Surface> | undefined): void {
        const app = this.#app;

        if (this.#quiet()) {
            return;
        }

        for (const surface of Object.values(items ?? {})) {
            const mark = `${String(id)}/${surface.id}`;

            if (
                surface.status !== "open" ||
                surface.wait === undefined ||
                this.#surfaceIds.has(mark) ||
                Date.now() - surface.createdAt > 120_000
            ) {
                continue;
            }

            this.#surfaceIds.add(mark);

            // A card older than two minutes is never announced, so the oldest marks can go.
            if (this.#surfaceIds.size > 1000) {
                this.#surfaceIds.delete(this.#surfaceIds.values().next().value!);
            }

            void (async () => {
                const root = app.rootOf(id);
                const title = await app.conversationTitle(root);

                for (const userId of await this.participants(root)) {
                    const user = app.config.userById(userId);

                    if (
                        user === undefined ||
                        !Object.values(controlsFor(surface, user)).includes(true)
                    ) {
                        continue;
                    }

                    void this.push(
                        userId,
                        id,
                        "approval",
                        {
                            title: `Pi needs you · ${title}`,
                            body: snippet(surface.title, 120),
                            url: `/s/${String(id)}`,
                            tag: `surface-${String(id)}-${surface.id}`,
                        },
                        "high",
                    );
                }
            })().catch((error: unknown) => app.log(`push failed: ${describe(error)}`));
        }
    }

    /**
     * Nobody can get a notification: push is off on this server, and no embedder is connected.
     */
    #quiet(): boolean {
        return this.#app.pushStore === undefined && !this.#app.hasEmbedders();
    }

    /** People who take part in a session: whoever started it, wrote to Pi, or chatted there. */
    async participants(id: ConversationId): Promise<Set<string>> {
        const app = this.#app;
        const root = app.rootOf(id);
        const people = new Set<string>();
        const meta = app.sessionMeta(root);

        if (meta !== undefined) {
            people.add(app.policy.starter(meta));
        }

        for (const userId of Object.values(
            (await app.harness.snapshot(AuthorsDoc, root, context))?.entries ?? {},
        )) {
            people.add(userId);
        }

        for (const message of (await app.harness.snapshot(ChatDoc, root, context))?.messages ??
            []) {
            if (message.kind !== "event") {
                people.add(message.userId);
            }
        }

        return people;
    }

    close(): void {
        for (const timer of this.#doneTimers.values()) {
            clearTimeout(timer);
        }

        this.#doneTimers.clear();
    }
}
