/**
 * Copy one new worktree file on the disk that owns both folders. The runner executes this same function with literal
 * arguments (no shell). Keep its only dependencies inside the function.
 */
export async function copyWorktreeFile(
    root: string,
    tree: string,
    name: string,
    budget: number,
): Promise<number | "too-large" | "skip"> {
    const fs = await import("node:fs/promises");
    const { constants } = await import("node:fs");
    const path = await import("node:path");
    const parts = name.split("/");
    const windows = process.platform === "win32";

    if (
        !Number.isSafeInteger(budget) ||
        budget < 0 ||
        parts.some(
            (part) =>
                part === "" ||
                part === "." ||
                part === ".." ||
                part.toLowerCase() === ".git" ||
                (windows && /[\\:]|[. ]$/.test(part)),
        )
    ) {
        return "skip";
    }

    // Git reports names relative to the root. Do not follow links inside either checkout, including junctions.
    const leaf = parts.pop()!;
    const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

    const inside = async (base: string, create: boolean) => {
        let current = base;

        for (const part of parts) {
            current = path.join(current, part);

            if (create) {
                await fs.mkdir(current).catch((error: unknown) => {
                    if (errorCode(error) !== "EEXIST") {
                        throw error;
                    }
                });
            }

            const info = await fs.lstat(current);

            if (!info.isDirectory() || path.relative(current, await fs.realpath(current)) !== "") {
                return undefined;
            }
        }

        return current;
    };

    let input: Awaited<ReturnType<typeof fs.open>> | undefined;

    try {
        const sourceParent = await inside(await fs.realpath(root), false);

        if (sourceParent === undefined) {
            return "skip";
        }

        const source = path.join(sourceParent, leaf);
        const before = await fs.lstat(source, { bigint: true });

        if (!before.isFile()) {
            return "skip";
        }

        if (before.size > BigInt(budget)) {
            return "too-large";
        }

        input = await fs.open(
            source,
            constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        );
        const current = await input.stat({ bigint: true });

        if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino) {
            return "skip";
        }

        const parent = await inside(await fs.realpath(tree), true);

        if (parent === undefined || path.relative(parent, await fs.realpath(parent)) !== "") {
            return "skip";
        }

        const target = path.join(parent, leaf);
        const mode = 0o600 | (Number(current.mode) & 0o100);
        const output = await fs.open(target, "wx", mode).catch((error: unknown) => {
            if (errorCode(error) !== "EEXIST") {
                throw error;
            }
        });

        if (output === undefined) {
            return "skip";
        }

        const created = await output.stat({ bigint: true });
        const block = Buffer.alloc(Math.min(1024 * 1024, budget + 1));
        let committed = false;

        try {
            let copied = 0;

            for (;;) {
                const { bytesRead } = await input.read(
                    block,
                    0,
                    Math.min(block.length, budget - copied + 1),
                    copied,
                );

                if (bytesRead === 0) {
                    committed = true;

                    return copied;
                }

                if (bytesRead > budget - copied) {
                    return "too-large";
                }

                for (let written = 0; written < bytesRead;) {
                    const { bytesWritten } = await output.write(
                        block,
                        written,
                        bytesRead - written,
                    );

                    if (bytesWritten === 0) {
                        throw new Error("Could not write the worktree file.");
                    }

                    written += bytesWritten;
                }

                copied += bytesRead;
            }
        } finally {
            await output.close();

            if (!committed && path.relative(parent, await fs.realpath(parent)) === "") {
                const partial = await fs.lstat(target, { bigint: true }).catch(() => undefined);

                if (partial?.dev === created.dev && partial.ino === created.ino) {
                    await fs.unlink(target);
                }
            }
        }
    } catch (error) {
        if (errorCode(error) === "ENOENT" || errorCode(error) === "ELOOP") {
            return "skip";
        }

        throw error;
    } finally {
        await input?.close();
    }
}
