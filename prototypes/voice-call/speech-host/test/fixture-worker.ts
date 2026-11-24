import { appendFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parentPort, threadId } from "node:worker_threads";
import { decodeWav } from "../audio.ts";
import type { Output, Reply, Work } from "../engine.ts";
import { errorMessage, HttpError } from "../errors.ts";

const port = parentPort!;
let directory: string;

async function run(command: Work): Promise<Output> {
    if (command.kind === "load") {
        directory = command.directory;
        await appendFile(join(directory, "calls"), `load ${threadId}\n`);

        return { kind: "load", loadMs: 123, numSpeakers: 8 };
    }

    if (command.kind === "speech") {
        await appendFile(join(directory, "calls"), command.text + "\n");

        if (command.text === "Hold.") {
            const end = performance.now() + 5000;

            // The test controls when this sentence completes.
            while (!(await stat(join(directory, "release")).catch(() => false))) {
                if (performance.now() >= end) {
                    throw new Error("Test did not release the sentence");
                }

                await sleep(15);
            }
        }

        return { kind: "speech", pcm: Uint8Array.of(0, 128, 0, 0, 255, 127) };
    }

    if (command.format === "wav") {
        decodeWav(command.bytes);
    }

    return { kind: "transcription", text: `From ${command.format}.` };
}

port.on("message", async (command: Work) => {
    let reply: Reply;

    try {
        reply = { output: await run(command) };
    } catch (error) {
        const http =
            error instanceof HttpError
                ? error
                : new HttpError(500, "fixture_error", errorMessage(error));

        reply = { error: { status: http.status, code: http.code, message: http.message } };
    }

    port.postMessage(reply);
});
