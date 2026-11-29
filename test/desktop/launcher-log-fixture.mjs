// NODE_OPTIONS import used only by the installed-app test, in place of starting the launcher.
import { writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const state = process.env.PI_POCKET_DESKTOP_STATE;
const secret = "synthetic-private-data-not-for-logs";

async function waitFor(name) {
    const until = Date.now() + 30_000;

    while (Date.now() < until) {
        if (await stat(join(state, name)).catch(() => null)) {
            return;
        }

        await delay(100);
    }

    process.exit(18);
}

if (
    state &&
    process.env.PI_POCKET_DIAGNOSTICS_SMOKE === "1" &&
    process.argv.includes("--desktop")
) {
    // This exits before real server code runs. The PID lets the test prove rotation happened in-run.
    await writeFile(join(state, "fixture-launcher"), String(process.pid));
    await waitFor("flush-output");
    await new Promise((done) =>
        process.stdout.write(`  The server stopped (${secret}); trying again.\n`, done),
    );
    await new Promise((done) =>
        process.stderr.write(
            `Could not run the server: ${secret}\n` + "x".repeat(131072) + ` ${secret}\n`,
            done,
        ),
    );
    await waitFor("exit-launcher");
    process.exit(17);
}
