import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { errorMessage } from "./errors.ts";
import { startSpeechHost, type HostOptions } from "./server.ts";

const help = `bin: ${process.argv[1]}
description: Serve local or upstream speech on 127.0.0.1.

Usage: node host.ts [--port 7843] [--data DIR] [--idle-minutes 10] [--config FILE]

  --port PORT           Listen port (0 selects a free port)
  --data DIR            Data root (default ~/.pi-pocket); models are in DIR/speech/models
  --idle-minutes MIN    Minutes before an idle model unloads; decimals are allowed
  --config FILE         Upstream config (default DIR/speech/speech-host.json if present)
  --help, -h            Show this help

Examples:
  node host.ts --data ./local-data
  node host.ts --port 7844 --data ./local-data --config ./speech-host.json`;

function argumentsForHost(): HostOptions | undefined {
    const { values } = parseArgs({
        options: {
            port: { type: "string", default: "7843" },
            data: { type: "string", default: join(homedir(), ".pi-pocket") },
            "idle-minutes": { type: "string", default: "10" },
            config: { type: "string" },
            help: { type: "boolean", short: "h" },
        },
    });

    if (values.help) {
        console.log(help);
        return;
    }

    const port = Number(values.port);
    const idleMs = Number(values["idle-minutes"]) * 60_000;

    if (!/^\d+$/.test(values.port) || !Number.isInteger(port) || port > 65535) {
        throw new Error("--port must be an integer from 0 to 65535");
    }

    if (!Number.isFinite(idleMs) || idleMs < 1 || idleMs > 2_147_483_647) {
        throw new Error("--idle-minutes must give an interval from 1 ms to 2147483647 ms");
    }

    if (!values.data.trim() || values.config === "") {
        throw new Error("--data and --config must name a path");
    }

    return { port, idleMs, dataDir: resolve(values.data), configFile: values.config };
}

async function main(): Promise<void> {
    let options: HostOptions | undefined;

    try {
        options = argumentsForHost();
    } catch (error) {
        console.log(`error: ${errorMessage(error)}\nhelp: Run node host.ts --help`);
        process.exitCode = 2;
        return;
    }

    if (!options) {
        return;
    }

    const host = await startSpeechHost(options);
    const stop = () => {
        void host.close().catch(fail);
    };

    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    console.log(`url: ${host.url}\nstatus: ready`);
}

function fail(error: unknown): void {
    console.log(`error: ${errorMessage(error)}`);
    process.exitCode = 1;
}

await main().catch(fail);
