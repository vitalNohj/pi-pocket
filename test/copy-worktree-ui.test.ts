// A copy sheet sends its worktree choice for either computer, not only for this server.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const STUBS: Record<string, string> = {
    "preact/hooks": `export const useEffect = () => {}; export const useState = () => {};`,
    "../copy-draft.js": `export const chooseFolder = () => {}; export const copyDraft = () => {}; export const modelOf = () => {}; export const updateDraft = () => {}; export const useCopyDraft = () => {};`,
    "../folder-paths.js": `export const shortPath = () => {};`,
    "../runner-wait.js": `export const waitOnComputer = () => {};`,
    "../store.js": `export const actions = {}; export const api = () => {}; export const attempt = () => {}; export const canStart = () => true; export const canSteer = () => {}; export const closeSheet = () => {}; export const navigate = () => {}; export const notify = () => {}; export const openSheet = () => {}; export const serverTitle = () => "This server"; export const scoped = () => {}; export const store = {};`,
    "../ui.js": `export const html = () => {}; export const Icon = () => {}; export const Sheet = () => {}; export const Switch = () => {};`,
    "../worktree-preview.js": `export const useWorktreePreview = () => {}; export const WorktreePreview = () => {};`,
};
const hooks = registerHooks({
    resolve(specifier, context, next) {
        const stub = STUBS[specifier];

        return stub !== undefined && context.parentURL?.endsWith("/web/sheets/copy.js")
            ? { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true }
            : next(specifier, context);
    },
});
const { placeOf, worktreeLocked } = (await import(
    new URL("../web/sheets/copy.js", import.meta.url).href
)) as {
    placeOf(draft: Record<string, unknown>): Record<string, unknown> | undefined;
    worktreeLocked(
        draft: Record<string, unknown>,
        state: { allowed: boolean; there: boolean; worktreesEnabled: boolean },
    ): boolean;
};

hooks.deregister();

test("a worktree switch that is on can be turned off after a folder that is no repository is chosen", () => {
    const here = { allowed: true, there: false, worktreesEnabled: true };
    const noRepo = { cwd: "/plain", inRepository: false };

    // Off, in a folder that is no repository: it cannot be turned on.
    assert.equal(worktreeLocked({ ...noRepo, worktree: false }, here), true);
    // On, and then a folder that is no repository chosen: it can still be turned off.
    assert.equal(worktreeLocked({ ...noRepo, worktree: true }, here), false);
    // The owner's switch off: the same, it stops only turning it on.
    const off = { ...here, worktreesEnabled: false };
    const repo = { cwd: "/repo", inRepository: true };

    assert.equal(worktreeLocked({ ...repo, worktree: false }, off), true);
    assert.equal(worktreeLocked({ ...repo, worktree: true }, off), false);
    // No folder yet, or no right to start there: it cannot be pressed either way.
    assert.equal(worktreeLocked({ worktree: true }, here), true);
    assert.equal(worktreeLocked({ ...repo, worktree: true }, { ...here, allowed: false }), true);
});

for (const runner of [null, "computer"]) {
    test(`the copy sheet sends a worktree choice on ${runner ?? "this server"}`, () => {
        const source = { runner, cwd: "/repo" };
        const draft = { source, runner, cwd: source.cwd };

        assert.equal(placeOf({ ...draft, worktree: false }), undefined);
        assert.deepEqual(placeOf({ ...draft, worktree: true }), { worktree: true });
    });
}
