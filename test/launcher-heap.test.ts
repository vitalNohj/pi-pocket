// The server's heap limit (`src/launcher/heap.ts`): Node's own limit stops near 4 GB, so on a machine with more memory
// the launcher starts the server with a quarter of it. The live server ended 14 times in 3 days at Node's limit, on a
// machine with 31 GB.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
    existsSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serverHeapFlags } from "../src/launcher/heap.ts";

const GB = 1024 ** 3;
const MB = 1024 ** 2;
/** `process.constrainedMemory()` with no limit: 0 on some systems, the largest number on others. */
const NO_LIMIT = [0, 2 ** 64];
const root = mkdtempSync(join(realpathSync(tmpdir()), "pp-heap-"));
const LAUNCHER = fileURLToPath(new URL("../src/launcher/main.ts", import.meta.url));

after(() => rmSync(root, { recursive: true, force: true }));

test("a machine with more memory than Node counts on gives the server a quarter of it", () => {
    for (const constrained of NO_LIMIT) {
        assert.deepEqual(serverHeapFlags({ total: 32 * GB, constrained }, undefined), [
            "--max-old-space-size=8192",
        ]);
        assert.deepEqual(serverHeapFlags({ total: 31_354 * MB, constrained }, ""), [
            "--max-old-space-size=7838",
        ]);
        assert.deepEqual(serverHeapFlags({ total: 128 * GB, constrained }, "--no-warnings"), [
            "--max-old-space-size=32768",
        ]);
    }
});

test("Node's own limit stays where it is right: 16 GB of memory or less", () => {
    for (const constrained of NO_LIMIT) {
        for (const total of [2 * GB, 8 * GB, 16 * GB]) {
            assert.deepEqual(serverHeapFlags({ total, constrained }, undefined), []);
        }

        assert.deepEqual(serverHeapFlags({ total: 16 * GB + 4 * MB, constrained }, undefined), [
            "--max-old-space-size=4097",
        ]);
    }
});

test("a container's or a service's memory limit counts, not the machine's memory", () => {
    assert.deepEqual(serverHeapFlags({ total: 64 * GB, constrained: 8 * GB }, undefined), []);
    assert.deepEqual(serverHeapFlags({ total: 64 * GB, constrained: 24 * GB }, undefined), [
        "--max-old-space-size=6144",
    ]);
    // A limit above the machine's memory limits nothing.
    assert.deepEqual(serverHeapFlags({ total: 32 * GB, constrained: 64 * GB }, undefined), [
        "--max-old-space-size=8192",
    ]);
});

test("a limit in NODE_OPTIONS stays the server's: a flag on the command line would win over it", () => {
    const memory = { total: 64 * GB, constrained: 0 };

    for (const chosen of [
        "--max-old-space-size=2048",
        "--max_old_space_size=2048",
        "--max-old-space-size 2048",
        "--no-warnings --max-old-space-size=12000 --enable-source-maps",
    ]) {
        assert.deepEqual(serverHeapFlags(memory, chosen), [], chosen);
    }

    // Other options, and names that only look like it, choose no limit.
    for (const other of ["--max-semi-space-size=64", "--import=/x/--max-old-space-size.mjs", " "]) {
        assert.deepEqual(serverHeapFlags(memory, other), ["--max-old-space-size=16384"], other);
    }
});

test("Node takes the flag: a process started with it has that heap limit", () => {
    const [flag] = serverHeapFlags({ total: 32 * GB, constrained: 0 }, undefined);
    const probe = spawnSync(
        process.execPath,
        [
            flag!,
            "-e",
            'console.log(require("node:v8").getHeapStatistics().heap_size_limit / 1024 ** 2)',
        ],
        { encoding: "utf8", timeout: 30_000, env: { ...process.env, NODE_OPTIONS: "" } },
    );

    assert.equal(probe.status, 0, probe.stderr);
    const limit = Number(probe.stdout);

    // The limit Node reports adds the young generation to the old space.
    assert.ok(limit >= 8192 && limit < 8192 + 1024, `heap limit ${limit} MB`);
});

async function freePort(): Promise<number> {
    const probe = createServer();

    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as { port: number }).port;

    await new Promise((resolve) => probe.close(resolve));

    return port;
}

test("the launcher starts its server with the limit for this machine's memory", async () => {
    const home = mkdtempSync(join(root, "server-"));
    const seen = join(home, "seen.json");
    const preload = join(home, "seen.mjs");
    const port = await freePort();

    // The server is the launcher's child with a channel to it: it writes what it was started with, once.
    writeFileSync(
        preload,
        `
        import { writeFileSync } from "node:fs";
        import { getHeapStatistics } from "node:v8";
        if (process.env.PI_POCKET_LAUNCHER === "1" && process.send) {
            try {
                writeFileSync(
                    ${JSON.stringify(seen)},
                    JSON.stringify({ execArgv: process.execArgv, limit: getHeapStatistics().heap_size_limit }),
                    { flag: "wx" },
                );
            } catch {}
        }
    `,
    );
    const nodeOptions = `--import=${pathToFileURL(preload).href}`;
    const proc = spawn(
        process.execPath,
        [
            LAUNCHER,
            "--desktop",
            "--port",
            String(port),
            "--data",
            join(home, "data"),
            "--cwd",
            home,
        ],
        {
            env: {
                ...process.env,
                HOME: home,
                USERPROFILE: home,
                PI_CODING_AGENT_DIR: join(home, "agent"),
                PI_POCKET_GUARD: "off",
                PI_POCKET_ACCESS: "",
                NODE_OPTIONS: nodeOptions,
            },
            stdio: ["pipe", "pipe", "pipe"],
        },
    );
    let output = "";

    proc.stdout.on("data", (chunk) => (output += chunk));
    proc.stderr.on("data", (chunk) => (output += chunk));
    const exited = once(proc, "exit");

    try {
        const started = Date.now();

        while (!existsSync(seen) || readFileSync(seen, "utf8") === "") {
            assert.equal(proc.exitCode, null, `the launcher stopped:\n${output}`);
            assert.ok(Date.now() - started < 60_000, `no server in 60 seconds:\n${output}`);
            await new Promise((resolve) => setTimeout(resolve, 50));
        }

        const { execArgv, limit } = JSON.parse(readFileSync(seen, "utf8")) as {
            execArgv: string[];
            limit: number;
        };
        // What this machine's memory asks for: a flag above 16 GB, none at or below it.
        const expected = serverHeapFlags(
            { total: totalmem(), constrained: process.constrainedMemory() },
            nodeOptions,
        );

        assert.deepEqual(
            execArgv.filter((flag) => flag.startsWith("--max-old-space-size")),
            expected,
        );

        if (expected.length > 0) {
            const asked = Number(expected[0]!.split("=")[1]);

            assert.ok(asked > 4096);
            assert.ok(limit / MB >= asked, `the server's heap limit is ${limit / MB} MB`);
        }
    } finally {
        proc.stdin.end();
        await exited;
    }
});
