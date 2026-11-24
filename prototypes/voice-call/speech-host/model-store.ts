import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { modelBytes, type Asset, type LocalModel } from "./catalog.ts";
import { errorMessage, HttpError } from "./errors.ts";

const RECEIPT = ".speech-host-install.json";

function receipt(model: LocalModel): string {
    return JSON.stringify(model.assets.map(({ name, size, sha256 }) => ({ name, size, sha256 })));
}

export async function checkLayout(model: LocalModel, directory: string): Promise<void> {
    await Promise.all(
        model.requiredFiles.map(async (name) => {
            const info = await lstat(join(directory, name));
            const expected = model.archiveRoot
                ? undefined
                : model.assets.find((asset) => asset.name === name)?.size;

            if (
                !info.isFile() ||
                info.size === 0 ||
                (expected !== undefined && info.size !== expected)
            ) {
                throw new Error(`Missing or invalid model file: ${name}`);
            }
        }),
    );
}

export type Progress = {
    id: string;
    stage: "download" | "extract";
    bytes: number;
    totalBytes: number;
    file: string;
};

async function downloadFile(
    asset: Asset,
    path: string,
    signal: AbortSignal,
    report: (received: number) => void,
): Promise<void> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]);
    const hash = createHash("sha256");
    let bytes = 0;
    let lastUpdate = 0;

    report(0);

    try {
        const response = await fetch(asset.url, { signal: deadline });

        if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw new Error(`HTTP ${response.status}`);
        }

        await pipeline(
            response.body,
            async function* (source: AsyncIterable<Uint8Array>) {
                for await (const chunk of source) {
                    bytes += chunk.byteLength;

                    if (bytes > asset.size) {
                        throw new HttpError(
                            502,
                            "checksum_mismatch",
                            `${asset.name}: download exceeds the catalog size`,
                        );
                    }

                    hash.update(chunk);

                    if (performance.now() - lastUpdate >= 200) {
                        lastUpdate = performance.now();
                        report(bytes);
                    }

                    yield chunk;
                }
            },
            createWriteStream(path, { flags: "wx" }),
            { signal: deadline },
        );
    } catch (error) {
        signal.throwIfAborted();

        if (error instanceof HttpError) {
            throw error;
        }

        if ((error as NodeJS.ErrnoException).syscall) {
            throw new HttpError(
                500,
                "install_failed",
                `Cannot write ${asset.name}: ${errorMessage(error)}`,
            );
        }

        throw new HttpError(
            502,
            "download_failed",
            `Cannot download ${asset.name}: ${errorMessage(error)}`,
        );
    }

    if (bytes !== asset.size || hash.digest("hex") !== asset.sha256) {
        throw new HttpError(
            502,
            "checksum_mismatch",
            `${asset.name} does not match its catalog size and SHA-256`,
        );
    }

    report(bytes);
}

// Windows 10/11 tar.exe (bsdtar) and Unix tar autodetect bzip2 on extraction.
// Only the SHA-256-verified catalog archives reach this command. No shell is used.
async function extract(archive: string, directory: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
        const child = spawn("tar", ["-xf", archive, "-C", directory], {
            signal,
            stdio: ["ignore", "ignore", "pipe"],
            windowsHide: true,
        });
        let diagnostic = "";
        let failure: Error | undefined;

        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
            diagnostic = (diagnostic + chunk).slice(-2000);
        });
        child.once("error", (error) => {
            failure = error;
        });
        child.once("close", (code) => {
            if (code === 0 && !failure) {
                resolve();
            } else {
                const message = failure?.message ?? (diagnostic.trim() || `tar exit ${code}`);

                reject(new HttpError(500, "extract_failed", `Cannot extract with tar: ${message}`));
            }
        });
    });
}

export class ModelStore {
    readonly root: string;
    readonly #installed = new Set<string>();
    readonly #edits = new Set<string>();
    #downloading = false;

    constructor(dataDir: string) {
        this.root = join(dataDir, "speech", "models");
    }

    async scan(catalog: readonly LocalModel[]): Promise<void> {
        await Promise.all(
            catalog.map(async (model) => {
                const directory = this.#path(model.id);

                try {
                    if ((await readFile(join(directory, RECEIPT), "utf8")) === receipt(model)) {
                        await checkLayout(model, directory);
                        this.#installed.add(model.id);
                    }
                } catch {
                    // An incomplete or obsolete install is not usable. A download can replace it.
                }
            }),
        );
    }

    has(id: string): boolean {
        return this.#installed.has(id) && !this.#edits.has(id);
    }

    directory(id: string): string {
        if (this.#edits.has(id)) {
            throw new HttpError(409, "model_busy", `${id} is being changed`);
        }

        if (!this.has(id)) {
            throw new HttpError(
                409,
                "model_not_installed",
                `Download ${id} with POST /v1/speech/models/${id}/download first`,
            );
        }

        return this.#path(id);
    }

    async install(
        model: LocalModel,
        signal: AbortSignal,
        report: (progress: Progress) => void,
    ): Promise<void> {
        const { id } = model;

        if (this.has(id)) {
            return;
        }

        if (this.#downloading || this.#edits.has(id)) {
            throw new HttpError(
                409,
                "model_busy",
                "A model download is in progress or this model is being changed",
            );
        }

        this.#downloading = true;
        this.#edits.add(id);
        let staging: string | undefined;

        try {
            await mkdir(this.root, { recursive: true });
            staging = await mkdtemp(join(this.root, ".download-"));
            const totalBytes = modelBytes(model);
            let completed = 0;

            // Use one download stream at a time. Report progress as a cumulative byte count.
            for (const asset of model.assets) {
                await downloadFile(asset, join(staging, asset.name), signal, (received) => {
                    report({
                        id,
                        stage: "download",
                        bytes: completed + received,
                        totalBytes,
                        file: asset.name,
                    });
                });
                completed += asset.size;
            }

            let content = staging;

            if (model.archiveRoot) {
                const file = model.assets[0].name;

                report({ id, stage: "extract", bytes: completed, totalBytes, file });
                await extract(join(staging, file), staging, signal);
                content = join(staging, model.archiveRoot);
            }

            await checkLayout(model, content);
            await writeFile(join(content, RECEIPT), receipt(model), { flag: "wx" });
            signal.throwIfAborted();
            await rm(this.#path(id), { recursive: true, force: true });
            await rename(content, this.#path(id));
            this.#installed.add(id);
        } finally {
            try {
                if (staging) {
                    await rm(staging, { recursive: true, force: true });
                }
            } finally {
                this.#edits.delete(id);
                this.#downloading = false;
            }
        }
    }

    async remove(model: LocalModel, unload: () => Promise<void>): Promise<void> {
        const { id } = model;

        if (this.#edits.has(id)) {
            throw new HttpError(409, "model_busy", `${id} is being changed`);
        }

        this.#edits.add(id);

        try {
            await unload();
            await rm(this.#path(id), { recursive: true, force: true });
            this.#installed.delete(id);
        } finally {
            this.#edits.delete(id);
        }
    }

    #path(id: string): string {
        return join(this.root, id);
    }
}
