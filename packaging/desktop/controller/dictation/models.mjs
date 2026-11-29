import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";

const DISK_RESERVE = 64 * 1024 ** 2;

class ModelSpaceError extends Error {
    constructor() {
        super("Not enough space for this model. Free up space or choose a smaller model.");
        this.code = "dictation-model-space";
    }
}

// A model becomes installed only after every pin verifies. Removing a model never deletes another model's files.
export class SpeechModels {
    #disk;

    constructor(folder, extension, { disk = statfs } = {}) {
        this.root = join(folder, "speech-models-v1");
        this.extension = extension;
        this.#disk = disk;
        this.selected = null;
        this.installed = [];
    }

    async ensureFolder() {
        await mkdir(this.root, { recursive: true, mode: 0o700 });

        if (!(await lstat(this.root)).isDirectory()) {
            throw new Error("Invalid speech model folder");
        }
    }

    async open() {
        await this.ensureFolder();
        const entries = await readdir(this.root, { withFileTypes: true });
        const stage = /^partial-[\da-f-]{36}$/;

        for (const entry of entries) {
            if (stage.test(entry.name)) {
                await rm(join(this.root, entry.name), { recursive: true, force: true });
            } else if (entry.isDirectory() && this.extension.modelById(entry.name)) {
                this.installed.push(entry.name);
            }
        }

        const saved = await this.#selection();

        this.selected = this.installed.includes(saved) ? saved : (this.installed[0] ?? null);
    }

    async #selection() {
        const path = join(this.root, "selected");
        const info = await lstat(path).catch(() => null);

        return info?.isFile() && info.size <= 64 ? readFile(path, "utf8") : null;
    }

    #stage() {
        return join(this.root, `partial-${randomUUID()}`);
    }

    async #saveSelection(id) {
        const next = this.#stage();

        try {
            await writeFile(next, id ?? "", { flag: "wx", mode: 0o600 });
            await rename(next, join(this.root, "selected"));
            this.selected = id;
        } finally {
            await rm(next, { force: true }).catch(() => {});
        }
    }

    async select(id, signal = AbortSignal.timeout(90_000)) {
        if (!this.installed.includes(id)) {
            throw new Error("Download the model first.");
        }

        const { modelById, ModelCache } = this.extension;
        const cache = new ModelCache(this.folder(id));

        for (const pin of modelById(id).files) {
            await cache.installedFile(pin, signal);
        }

        signal.throwIfAborted();
        await this.#saveSelection(id);
    }

    async install(id, signal, progress) {
        if (this.installed.includes(id)) {
            return;
        }

        const { modelById, modelSize, ModelCache } = this.extension;
        const model = modelById(id);

        if (!model) {
            throw new Error("Unknown speech model");
        }

        await this.ensureFolder();
        const total = modelSize(model);
        const { bavail, bsize } = await this.#disk(this.root);

        // The immutable catalogue bounds the store. Leave room on this volume for other app data.
        if (bavail * bsize < total + DISK_RESERVE) {
            throw new ModelSpaceError();
        }

        signal.throwIfAborted();
        const stage = this.#stage();
        const destination = this.folder(id);
        const cache = new ModelCache(stage, { limit: total });
        let written = 0;

        try {
            progress(written, total);

            for (const file of model.files) {
                await cache.withFile(file, signal, async () => {
                    written += file.size;
                    progress(written, total);
                });
            }

            signal.throwIfAborted();
            await rename(stage, destination);

            try {
                if (!this.selected) {
                    await this.#saveSelection(id);
                }
            } catch (error) {
                await rename(destination, stage);

                throw error;
            }

            this.installed.push(id);
        } catch (error) {
            // Free space can change during a download. ModelCache also reports a disk shortage as 507.
            if (error?.code === "ENOSPC" || error?.status === 507) {
                throw new ModelSpaceError();
            }

            throw error;
        } finally {
            await rm(stage, { recursive: true, force: true }).catch(() => {});
        }
    }

    async remove(id) {
        if (!this.installed.includes(id)) {
            throw new Error("Download the model first.");
        }

        const folder = this.folder(id);
        const stage = this.#stage();
        const remaining = this.installed.filter((item) => item !== id);

        // Do not partly delete an installed slot. Failed selection writes leave the old slot in place.
        await rename(folder, stage);

        try {
            if (id === this.selected) {
                await this.#saveSelection(remaining[0] ?? null);
            }
        } catch (error) {
            await rename(stage, folder);

            throw error;
        }

        this.installed = remaining;
        await rm(stage, { recursive: true, force: true });
    }

    folder(id) {
        return join(this.root, id);
    }
}
