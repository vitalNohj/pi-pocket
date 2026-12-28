// A person who leaves a computer (removed, no longer chosen, or no longer given a folder) hands their sessions and tasks
// there to who is in charge (`access-changes.ts` `handOver`): their own sessions, and the tasks they set up on sessions shared with
// them; in one commit, so a restart finishes a removal it cut short; and Pi then works for who has the session. The
// same for a session that is no longer shared with them (`commands.ts` `shareSession`): one rule (`access-changes.ts`
// `handTasks`), and the tasks always go to who is in charge of the session's computer, never to its starter.
import {
    type App,
    cleanUp,
    context,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    work,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { newIdentity } from "../src/server/runner-link/secure-link.ts";
import { THIS_SERVER } from "../src/server/access.ts";
import { BackgroundDoc, HooksDoc, ScheduleDoc, SessionsDoc } from "../src/server/docs.ts";

const data = join(root, "hand-over-data");
let app: App;

after(async () => {
    await app?.close();
    cleanUp();
});

/** A webhook on `target` that `by` made, saved as `hooks.ts` saves one. */
async function hookOf(id: string, by: string, target: ConversationId): Promise<void> {
    await app.harness.commit(async (tx) => {
        (await tx.doc(HooksDoc)).items[id] = {
            id,
            secret: `${id}-secret`,
            name: id,
            instructions: "Look",
            target: Number(target),
            by,
            createdAt: Date.now(),
            count: 0,
        };
    }, context);
}

/** A repeating schedule on `target` that `by` set, saved as `schedules.ts` saves one. */
async function scheduleOf(id: string, by: string, target: ConversationId): Promise<void> {
    await app.harness.commit(async (tx) => {
        (await tx.doc(ScheduleDoc, target)).items[id] = {
            id,
            text: "Check",
            content: "Check",
            next: Date.now() + 3_600_000,
            every: { minutes: 60 },
            zone: "UTC",
            by,
            createdAt: Date.now(),
            runs: 0,
        } as never;
    }, context);
}

/**
 * A command Pi ran in the background in `target` for `by`, as `background.ts` saves one. It ended and tells nobody, so
 * nothing acts on it here.
 */
async function commandOf(
    id: string,
    by: string,
    target: ConversationId,
    more: { toldAt?: number } = {},
): Promise<void> {
    await app.harness.commit(async (tx) => {
        (await tx.doc(BackgroundDoc, target)).items[id] = {
            id,
            command: "true",
            cwd: work,
            pid: 0,
            startedAt: Date.now(),
            status: "exited",
            code: 0,
            endedAt: Date.now(),
            notify: false,
            requestedBy: by,
            taskId: `${id}-task`,
            ...more,
        } as never;
    }, context);
}

async function commandBy(target: ConversationId, id: string): Promise<string | undefined> {
    return (await app.harness.snapshot(BackgroundDoc, target, context))?.items[id]?.requestedBy;
}

async function hookBy(id: string): Promise<string | undefined> {
    return (await app.harness.snapshot(HooksDoc, context))?.items[id]?.by;
}

async function scheduleBy(target: ConversationId, id: string): Promise<string | undefined> {
    return (await app.harness.snapshot(ScheduleDoc, target, context))?.items[id]?.by;
}

/** The session is `person`'s, and shared with `shared`. */
async function sessionOf(id: ConversationId, person: string, shared: string[] = []): Promise<void> {
    await app.harness.commit(async (tx) => {
        const meta = (await tx.doc(SessionsDoc)).items[String(id)]!;

        meta.createdBy = person;

        if (shared.length > 0) {
            meta.sharedWith = shared;
        }
    }, context);
}

test("a person no longer chosen hands over the tasks they set up on a session shared with them", async () => {
    app = await openApp(scriptedModel(), data);

    const alex = app.config.addUser("Alex", "guest").user;
    const bea = app.config.addUser("Bea", "guest").user;

    app.config.setUsers(THIS_SERVER, [alex.id, bea.id]);

    // Bea's session, shared with Alex; Alex set up a webhook and a schedule on it.
    const beas = await newSession(app);

    await sessionOf(beas, bea.id, [alex.id]);
    await hookOf("alex-on-beas", alex.id, beas);
    await scheduleOf("alex-schedule", alex.id, beas);

    // Bea's own hook stays hers.
    await hookOf("bea-own", bea.id, beas);

    // Alex is taken off this server: the tasks go to who is in charge of it, the owner; not to the session's starter.
    await app.accessChanges.choosePeople(THIS_SERVER, [bea.id]);
    assert.equal(await hookBy("alex-on-beas"), owner(app).id, "the hook goes to who is in charge");
    assert.equal(
        await scheduleBy(beas, "alex-schedule"),
        owner(app).id,
        "and so does the schedule",
    );
    assert.equal(await hookBy("bea-own"), bea.id);
    const hooks = (await app.harness.snapshot(HooksDoc, context))!.items;

    assert.ok(
        hooks["alex-on-beas"]?.secret !== "alex-on-beas-secret",
        "transfer changes the secret",
    );
    assert.ok(hooks["bea-own"]?.secret === "bea-own-secret", "an unchanged owner keeps the secret");

    // A task on a session still shared with the person stays theirs.
    const kept = await newSession(app);

    app.config.setUsers(THIS_SERVER, [alex.id, bea.id]);
    await sessionOf(kept, bea.id, [alex.id]);
    await hookOf("alex-kept", alex.id, kept);
    await app.accessChanges.handOver(alex.id, THIS_SERVER);
    assert.equal(await hookBy("alex-kept"), alex.id, "they may still steer there");
});

test("a removal a restart cut short is finished at the next start", async () => {
    const carl = app.config.addUser("Carl", "guest").user;

    app.config.setUsers(THIS_SERVER, [carl.id]);

    const his = await newSession(app);

    await sessionOf(his, carl.id);
    await hookOf("carl-hook", carl.id, his);
    await scheduleOf("carl-schedule", carl.id, his);

    // Removed, and the server stops before the hand-over is saved.
    app.config.removeUser(carl.id);
    await app.close();

    app = await openApp(scriptedModel(), data);
    assert.equal(app.sessionMeta(his)?.createdBy, owner(app).id, "the session is the owner's");
    assert.equal(await hookBy("carl-hook"), owner(app).id, "so is its hook");
    assert.equal(await scheduleBy(his, "carl-schedule"), owner(app).id, "and its schedule");
});

test("startup hands over a pending command even if it is the only reference to a removed person", async () => {
    const person = app.config.addUser("Command creator", "guest").user;
    const session = await newSession(app);

    await commandOf("pending-only", person.id, session);
    app.config.removeUser(person.id);
    await app.close();

    app = await openApp(scriptedModel(), data);
    assert.equal(await commandBy(session, "pending-only"), owner(app).id);
});

test("Pi works for who has the session now, and a linked session still starts", async () => {
    const dana = app.config.addUser("Dana", "guest").user;

    app.config.setUsers(THIS_SERVER, [dana.id]);

    const hers = await newSession(app);

    await sessionOf(hers, dana.id);
    // Dana wrote last: Pi works for her.
    await app.commands.submit(hers, dana, { text: "Do the thing", requestId: "dana-1" });

    for (let tries = 0; tries < 50 && app.attribution.requesterOf(hers) !== dana.id; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
    }

    assert.equal(app.attribution.requesterOf(hers), dana.id);

    await app.accessChanges.removeUser(owner(app), dana.id);
    assert.equal(app.sessionMeta(hers)?.createdBy, owner(app).id);
    assert.equal(
        app.attribution.requesterOf(hers),
        owner(app).id,
        "Pi now works for who has the session",
    );
});

test("taking one session from a person leaves the tasks on their other sessions with them", async () => {
    // Pat was never chosen for this server: two of the owner's sessions are shared with her, one at a time.
    const pat = app.config.addUser("Pat", "guest").user;
    const taken = await newSession(app);
    const kept = await newSession(app);
    const never = await newSession(app);

    await sessionOf(taken, owner(app).id, [pat.id]);
    await sessionOf(kept, owner(app).id, [pat.id]);
    await sessionOf(never, owner(app).id);
    assert.equal(app.policy.mayUse(pat, THIS_SERVER), false);
    assert.equal(
        app.policy.maySteer(pat, String(kept)),
        true,
        "a share counts without being chosen",
    );

    await hookOf("pat-taken", pat.id, taken);
    await scheduleOf("pat-taken-schedule", pat.id, taken);
    await hookOf("pat-kept", pat.id, kept);
    await scheduleOf("pat-kept-schedule", pat.id, kept);
    // A task of hers on a session she does not have: for a hand-over of everything, not for this.
    await hookOf("pat-never", pat.id, never);

    await app.accessChanges.revokeSession(owner(app), taken, pat.id);
    assert.equal(app.canSee(pat, taken), false);
    assert.equal(await hookBy("pat-taken"), owner(app).id, "its tasks go to who is in charge");
    assert.equal(await scheduleBy(taken, "pat-taken-schedule"), owner(app).id);
    assert.equal(app.policy.maySteer(pat, String(kept)), true, "she still steers the other");
    assert.equal(await hookBy("pat-kept"), pat.id, "and its tasks stay hers");
    assert.equal(await scheduleBy(kept, "pat-kept-schedule"), pat.id);
    assert.equal(await hookBy("pat-never"), pat.id, "nothing else of hers is touched");

    // A hand-over of everything of hers here follows the same rule as what she may steer.
    await app.accessChanges.handOver(pat.id, THIS_SERVER);
    assert.equal(
        await hookBy("pat-kept"),
        pat.id,
        "a session shared with her is still hers to steer",
    );
    assert.equal(await scheduleBy(kept, "pat-kept-schedule"), pat.id);
    assert.equal(await hookBy("pat-never"), owner(app).id, "one she does not have is not");

    // Ivy is invited to two sessions alone.
    const first = await newSession(app);
    const second = await newSession(app);
    const ivy = app.config.addUser("Ivy", "guest", [String(first), String(second)]).user;

    await hookOf("ivy-first", ivy.id, first);
    await hookOf("ivy-second", ivy.id, second);
    await app.accessChanges.revokeSession(owner(app), first, ivy.id);
    assert.deepEqual(app.config.userById(ivy.id)?.sessions, [String(second)]);
    assert.equal(await hookBy("ivy-first"), owner(app).id);
    assert.equal(
        await hookBy("ivy-second"),
        ivy.id,
        "the task on the session she is still invited to",
    );
    await app.accessChanges.handOver(ivy.id, THIS_SERVER);
    assert.equal(await hookBy("ivy-second"), ivy.id);
});

test("a session no longer shared with a person: the tasks they set up on it go to who is in charge of its computer", async () => {
    const ana = app.config.addUser("Ana", "guest").user;
    const bo = app.config.addUser("Bo", "guest").user;
    const cy = app.config.addUser("Cy", "guest").user;

    app.config.setUsers(THIS_SERVER, [...(app.config.server.users ?? []), ana.id, bo.id, cy.id]);

    // On this server the owner is in charge. Bo's session, shared with Ana, who set up tasks on it.
    const here = await newSession(app);
    const other = await newSession(app);

    await sessionOf(here, bo.id, [ana.id]);
    await sessionOf(other, bo.id, [ana.id]);
    await hookOf("ana-here", ana.id, here);
    await scheduleOf("ana-here-schedule", ana.id, here);
    await commandOf("ana-here-command", ana.id, here);
    await commandOf("ana-here-told", ana.id, here, { toldAt: 1 });
    await hookOf("bo-here", bo.id, here);
    await hookOf("ana-other", ana.id, other);
    // Ana wrote last: Pi works for her there.
    await app.commands.submit(here, ana, { text: "Do the thing", requestId: "ana-1" });

    for (let tries = 0; tries < 50 && app.attribution.requesterOf(here) !== ana.id; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
    }

    assert.equal(app.attribution.requesterOf(here), ana.id);

    // Bo, its starter, stops sharing it.
    assert.deepEqual(await app.commands.shareSession(here, bo, []), []);
    assert.equal(app.canSee(ana, here), false);
    assert.equal(
        await hookBy("ana-here"),
        owner(app).id,
        "to who is in charge of this server, not to the session's starter",
    );
    assert.equal(await scheduleBy(here, "ana-here-schedule"), owner(app).id);
    assert.equal(await commandBy(here, "ana-here-command"), owner(app).id, "a background command");
    assert.equal(await commandBy(here, "ana-here-told"), ana.id, "one Pi was told of is as it was");
    assert.equal(await hookBy("bo-here"), bo.id, "the starter's own tasks stay");
    assert.equal(await hookBy("ana-other"), ana.id, "and hers on a session she still has");
    assert.equal(app.attribution.requesterOf(here), owner(app).id, "Pi works for them now");

    // Who still has the session another way keeps their tasks: Cy accesses all sessions in its folder.
    await app.accessChanges.giveFolders(owner(app), THIS_SERVER, cy.id, [work]);
    await app.accessChanges.seeFolder(owner(app), THIS_SERVER, cy.id, work, true);
    assert.deepEqual(await app.commands.shareSession(other, bo, [ana.id, cy.id]), [ana.id, cy.id]);
    await hookOf("cy-other", cy.id, other);
    assert.deepEqual(await app.commands.shareSession(other, bo, [ana.id]), [ana.id]);
    assert.equal(app.canSee(cy, other), true, "by its folder");
    assert.equal(await hookBy("cy-other"), cy.id);
    assert.equal(await hookBy("ana-other"), ana.id, "nobody else's is touched");
    await app.accessChanges.seeFolder(owner(app), THIS_SERVER, cy.id, work, false);

    // On a linked computer, who linked it is in charge: not the owner, and not the session's starter.
    const lin = app.config.addUser("Lin", "guest").user;
    const laptop = app.config.addRunner("Laptop", lin.id, newIdentity().publicKey).id;

    await app.accessChanges.choosePerson(laptop, ana.id, true);
    await app.accessChanges.choosePerson(laptop, bo.id, true);

    const there = await newSession(app);

    await app.harness.commit(async (tx) => {
        const meta = (await tx.doc(SessionsDoc)).items[String(there)]!;

        meta.runner = laptop;
        meta.createdBy = bo.id;
        meta.sharedWith = [ana.id];
    }, context);
    await hookOf("ana-there", ana.id, there);
    await scheduleOf("ana-there-schedule", ana.id, there);
    assert.equal(app.policy.maySteer(ana, String(there)), true);

    assert.deepEqual(await app.commands.shareSession(there, bo, []), []);
    assert.equal(await hookBy("ana-there"), lin.id, "to who linked it");
    assert.equal(await scheduleBy(there, "ana-there-schedule"), lin.id);
});

test("a person limited to sessions hands over the other sessions they started, and their tasks on what they no longer see", async () => {
    const boss = owner(app);
    const rae = app.config.addUser("Rae", "guest").user;
    const now = () => app.config.userById(rae.id)!;
    const startedBy = (id: ConversationId) => app.sessionMeta(id)?.createdBy;

    await app.accessChanges.choosePerson(THIS_SERVER, rae.id, true);

    // Two sessions she started, and one of the owner's that is shared with her; a task of hers on each.
    const hers = await newSession(app);
    const kept = await newSession(app);
    const shared = await newSession(app);
    const added = await newSession(app);

    await sessionOf(hers, rae.id);
    await sessionOf(kept, rae.id);
    await sessionOf(shared, boss.id, [rae.id]);
    await hookOf("rae-hers", rae.id, hers);
    await hookOf("rae-kept", rae.id, kept);
    await hookOf("rae-shared", rae.id, shared);
    await scheduleOf("rae-hers-schedule", rae.id, hers);

    // Limited to one of them: she uses no computer now, and sees that session alone.
    app.accessChanges.setAccess(boss, rae.id, { sessions: [String(kept)] });
    assert.deepEqual(app.config.handOvers(THIS_SERVER), [rae.id], "owed in the save of the limit");
    await app.accessChanges.settle();
    assert.deepEqual(app.config.handOvers(THIS_SERVER), []);
    assert.equal(app.policy.maySee(now(), String(kept)), true);
    assert.equal(startedBy(kept), rae.id, "the one she is limited to stays hers");
    assert.equal(await hookBy("rae-kept"), rae.id, "with her task on it");
    assert.equal(app.policy.maySee(now(), String(hers)), false);
    assert.equal(startedBy(hers), boss.id, "the other goes to who is in charge");
    assert.equal(await hookBy("rae-hers"), boss.id);
    assert.equal(await scheduleBy(hers, "rae-hers-schedule"), boss.id);
    assert.equal(
        await hookBy("rae-shared"),
        boss.id,
        "and her task on a session she no longer sees",
    );

    // One more session in her limit takes nothing from her: nothing is owed.
    app.accessChanges.setAccess(boss, rae.id, { sessions: [String(kept), String(added)] });
    assert.deepEqual(app.config.handOvers(THIS_SERVER), []);
    await hookOf("rae-added", rae.id, added);

    // One fewer: her task on the one she lost is owed, and handed over.
    app.accessChanges.setAccess(boss, rae.id, { sessions: [String(kept)] });
    assert.deepEqual(app.config.handOvers(THIS_SERVER), [rae.id]);
    await app.accessChanges.settle();
    assert.equal(await hookBy("rae-added"), boss.id);
    assert.equal(await hookBy("rae-kept"), rae.id);

    // The limit lifted: what was handed over stays where it went.
    app.accessChanges.setAccess(boss, rae.id, { sessions: null });
    await app.accessChanges.settle();
    assert.equal(startedBy(hers), boss.id);
    assert.equal(app.policy.maySee(now(), String(hers)), false);
    assert.equal(startedBy(kept), rae.id);
    assert.equal(app.policy.maySee(now(), String(kept)), true);
});
