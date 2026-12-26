import {
    cleanUp,
    lastText,
    newSession,
    openApp,
    root,
    scriptedModel,
    type App,
} from "./helpers.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createHandler } from "../src/server/http.ts";

/** A local Pi Pocket with no provider network and a model that writes exactly the requested fixture file. */
export async function changesLab(host = "127.0.0.1") {
    const app = await openApp(
        scriptedModel((request) => {
            const { role, text } = lastText(request as never);
            const match =
                role === "user"
                    ? /(?:^|\n)(write|edit|fail|shell) ([a-z0-9-]+\.txt)$/.exec(text)
                    : null;
            const [, tool, path] = match ?? [];

            if (!path) {
                return fauxAssistantMessage([fauxText("Done.")]);
            }

            const call =
                tool === "write"
                    ? fauxToolCall("write", { path, content: "changed\n" })
                    : tool === "shell"
                      ? fauxToolCall("bash", { command: `printf 'changed\\n' > ${path}` })
                      : fauxToolCall("edit", {
                            path,
                            edits: [
                                {
                                    oldText: tool === "fail" ? "not there" : "original",
                                    newText: "changed",
                                },
                            ],
                        });

            return fauxAssistantMessage([call], { stopReason: "toolUse" });
        }),
    );
    const committed = new Map<number, number>();
    const observer = app.harness.observeCommits({
        advance: (publication) => {
            for (const change of publication.changes) {
                if (change.type === "entry" && change.value.kind === "pi.tool-result") {
                    committed.set(Number(change.value.id), Date.now());
                }
            }
        },
        end: () => {},
    });
    const listen = { host, port: 0 };
    const server = createServer(createHandler({ app, listen, restart: () => {} }));

    await new Promise<void>((resolve) => server.listen(0, listen.host, resolve));
    const base = `http://${listen.host}:${(server.address() as AddressInfo).port}`;

    return {
        app,
        base,
        login: `${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
        committed,
        async close() {
            observer.detach();
            server.close();
            server.closeAllConnections();
            await app.close();
            cleanUp();
        },
    };
}

export function changesSession(app: App, files: string[] = []) {
    const cwd = mkdtempSync(join(root, "repo-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd });

    git("init", "-q");

    for (const file of files) {
        writeFileSync(join(cwd, file), "original\n");
    }

    git("add", ".");
    git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "-qm",
        "init",
        "--allow-empty",
    );

    return newSession(app, cwd);
}

export const composer = ".composer textarea";
export const send = '.composer button[aria-label="Send"]:enabled';
export const menu = '.topbar [aria-label="Menu"]';
export const changesPlace = '.place[data-place="changes"]';
export const changesPanel = '.files-tile:not(.leaving) [aria-label="Changes"]:not([hidden])';
export const changeRow = (file: string) => `${changesPanel} .dr-file[data-path="${file}"]`;

export type ChangesTiming = {
    resultId: number;
    rowAt: number;
    seenToRow: number;
    full: number;
    scoped: number;
};

/** With the composer filled, time the saved edit result's arrival and the first frame with its new row. */
export function measureChange(file: string): string {
    return `(async () => {
        const { store } = await import("/store.js");
        const { view, conversationId } = store.state;
        const before = view.order.at(-1);
        const selector = ${JSON.stringify(changeRow(file))};
        const click = document.querySelector(${JSON.stringify(send)});
        if (!click || document.querySelector(selector)) throw new Error("Expected Send and no target Changes row");

        let resultId, seen;
        let full = 0, scoped = 0;
        const off = store.subscribe(() => {
            const { view } = store.state;
            if (resultId !== undefined) return;
            for (let i = view.order.length - 1; i >= 0 && view.order[i] > (before ?? 0); i--) {
                const entry = view.entries.get(view.order[i]);
                if (entry?.kind === "toolResult" && entry.name === "edit" && !entry.isError) {
                    resultId = entry.id;
                    seen = performance.now();
                    break;
                }
            }
        });
        const fetch = window.fetch;
        window.fetch = (url, ...args) => {
            const path = new URL(url, location.href).pathname;
            const prefix = "/api/c/" + conversationId + "/changes";
            if (path === prefix) full++;
            if (path === prefix + "/paths") scoped++;
            return fetch(url, ...args);
        };
        let observer, timeout;
        try {
            return await new Promise((resolve, reject) => {
                observer = new MutationObserver(() => {
                    if (resultId !== undefined && document.querySelector(selector)) {
                        resolve({ resultId, rowAt: Date.now(), seenToRow: performance.now() - seen, full, scoped });
                    }
                });
                observer.observe(document.body, { subtree: true, childList: true, attributes: true });
                timeout = setTimeout(() => reject(new Error("No automatic Changes row for " + selector)), 5000);
                click.click();
            });
        } finally {
            clearTimeout(timeout);
            observer?.disconnect();
            off();
            window.fetch = fetch;
        }
    })()`;
}
