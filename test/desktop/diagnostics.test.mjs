import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
    DIAGNOSTICS_LIMIT,
    diagnostics,
    uiWatchdog,
} from "../../packaging/desktop/controller/diagnostics/log.mjs";

function fixture() {
    let time = 0;
    const events = [];
    const watch = uiWatchdog(
        (...entry) => events.push(entry),
        () => time,
    );

    const advance = (ms) => {
        for (let left = ms; left > 0; left -= 250) {
            time += Math.min(left, 250);
            watch.check();
        }
    };

    const jump = (ms) => {
        time += ms;
    };

    return { events, watch, advance, jump };
}

test("one stall and one recovery use the safe action at onset", () => {
    const { events, watch, advance } = fixture();

    watch.action("settings.open");
    watch.action("secret-token");
    watch.beat(true);
    advance(3000);
    assert.deepEqual(events, []);
    advance(250);
    watch.action("window.open");
    advance(20_000);
    watch.beat(true);
    assert.deepEqual(events, [
        ["ui.stalled", "settings.open", 3250],
        ["ui.recovered", "settings.open", 23250],
    ]);
    advance(3250);
    assert.deepEqual(events[2], ["ui.stalled", "window.open", 3250]);
});

test("lock, sleep and controller gaps do not count as stalls or extend their duration", () => {
    const { events, watch, advance, jump } = fixture();

    advance(15_000); // No heartbeat yet.
    watch.beat(true);
    advance(1500);
    watch.beat(false); // Disarmed by lock or suspend.
    advance(15_000);
    watch.beat(true);
    jump(60_000); // Whole machine (or observer) suspended without notice.
    watch.check();
    advance(5000);
    assert.deepEqual(events, []);

    watch.beat(true);
    advance(3250);
    jump(360_000);
    watch.beat(true); // A resume packet can arrive before the observer's next check.
    watch.check();
    assert.deepEqual(events, [["ui.stalled", "none", 3250]]);
    advance(1000);
    jump(-5000); // Wall clock corrected backwards.
    watch.check();
    advance(5000);
    assert.equal(events.length, 1);
});

test("diagnostics write fixed events and rotate before crossing the byte limit", async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "pocket-diagnostics-"));
    const file = join(folder, "diagnostics.log");
    const old = join(folder, "diagnostics.old.log");
    const log = diagnostics(folder);

    t.after(() => rm(folder, { recursive: true, force: true }));
    await writeFile(file, Buffer.alloc(DIAGNOSTICS_LIMIT - 1, 65));
    log.write("secret-event", "ok");
    log.write("home.probe", "secret-token");
    log.write("view.exit", "http://fixture.test/login?once=not-a-token");
    log.write("ui.stalled", "settings.open", "transcript");
    log.write("controller.start");
    log.write("view.exit", "extra");
    await log.flush();
    assert.equal((await stat(old)).size, DIAGNOSTICS_LIMIT - 1);
    assert.match(
        await readFile(file, "utf8"),
        /^[\dTZ:.-]+ controller.start: ok\n[\dTZ:.-]+ view.exit: extra\n$/,
    );

    await writeFile(file, Buffer.alloc(DIAGNOSTICS_LIMIT, 66));
    log.write("ui.recovered", "settings.open", 4000);
    await log.flush();
    assert.equal((await stat(old)).size, DIAGNOSTICS_LIMIT);
    assert.match(
        await readFile(file, "utf8"),
        /ui\.recovered: settings\.open \(4000 ms without a heartbeat\)/,
    );
});
