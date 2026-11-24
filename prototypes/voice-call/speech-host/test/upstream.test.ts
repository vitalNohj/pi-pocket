import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { serve, scratch, start, until } from "./helpers.ts";

test(
    "upstream preserves JSON and multipart bytes, streams responses, and cancels on disconnect",
    { timeout: 10_000 },
    async (t) => {
        const dataDir = await scratch(t);
        const publicId = "remote-tts";
        const auth = "SPEECH_HOST_TEST_TOKEN";
        const requests: { url: string; body: Buffer; authorization?: string; type?: string }[] = [];
        let disconnected = false;
        const remote = await serve(t, async (request, response) => {
            const chunks: Buffer[] = [];

            for await (const chunk of request as AsyncIterable<Buffer>) {
                chunks.push(chunk);
            }

            requests.push({
                url: request.url!,
                body: Buffer.concat(chunks),
                authorization: request.headers.authorization,
                type: request.headers["content-type"],
            });

            if (request.url?.includes("transcriptions")) {
                response.writeHead(422, {
                    "content-type": "application/json",
                    "x-test-upstream": "multipart",
                });
                return response.end('{"error":"test upstream rejection"}');
            }

            response.once("close", () => {
                disconnected = !response.writableFinished;
            });
            response.writeHead(200, { "content-type": "audio/mpeg", "x-test-upstream": "speech" });
            response.write("first bytes");
            // The downstream client must get these bytes without waiting for end().
        });

        const configFile = join(dataDir, "speech-host.json");

        process.env[auth] = "example-test-secret";
        t.after(() => {
            delete process.env[auth];
        });
        await writeFile(
            configFile,
            JSON.stringify({
                upstream: [{ id: publicId, baseUrl: `${remote}/host/v1/`, apiKeyEnv: auth }],
            }),
        );
        const { url } = await start(t, { dataDir, configFile });
        const listing = await (await fetch(`${url}/v1/models`)).json();
        const status = await (await fetch(`${url}/health`)).json();

        assert.deepEqual(
            listing.data.map((model: { id: string }) => model.id),
            [publicId],
        );
        assert.equal(status.engines.at(-1).device, "remote");
        const json = ` { "model": "${publicId}", "response_format": "mp3", "instructions": "speak slowly" } `;
        const response = await fetch(`${url}/v1/audio/speech?arbitrary=1`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer incoming" },
            body: json,
        });
        const reader = response.body!.getReader();

        assert.equal(response.status, 200);
        assert.equal(response.headers.get("x-test-upstream"), "speech");
        assert.equal(response.headers.get("content-type"), "audio/mpeg");
        assert.equal(Buffer.from((await reader.read()).value!).toString(), "first bytes");
        assert.deepEqual(requests[0], {
            url: "/host/v1/audio/speech?arbitrary=1",
            body: Buffer.from(json),
            authorization: "Bearer example-test-secret",
            type: "application/json",
        });
        await reader.cancel();
        await until(async () => disconnected || undefined);

        const boundary = "----host-test-boundary";
        const multipart = Buffer.concat([
            Buffer.from(
                `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${publicId}\r\n`,
            ),
            Buffer.from(
                `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n`,
            ),
            Buffer.from([0, 128, 255, 127]),
            Buffer.from(`\r\n--${boundary}--\r\n`),
        ]);
        const type = `multipart/form-data; boundary=${boundary}`;
        const upload = await fetch(`${url}/v1/audio/transcriptions`, {
            method: "POST",
            headers: { "content-type": type },
            body: multipart,
        });

        assert.equal(upload.status, 422);
        assert.equal(upload.headers.get("x-test-upstream"), "multipart");
        assert.equal(await upload.text(), '{"error":"test upstream rejection"}');
        assert.deepEqual(requests[1], {
            url: "/host/v1/audio/transcriptions",
            body: multipart,
            authorization: "Bearer example-test-secret",
            type,
        });
    },
);
