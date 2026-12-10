# Fork decisions

This fork is [vitalNohj/pi-pocket](https://github.com/vitalNohj/pi-pocket). It follows upstream Pi Pocket, [TannerMidd/pi-pocket](https://github.com/TannerMidd/pi-pocket). This file lists what I chose here instead of upstream, and why, so that I can maintain the fork. It also shows which merge conflicts need me if I approve a catch-up with an upstream release.

This fork's work ships to this fork only. I do not write new upstream drafts or post to upstream. Links to earlier upstream PRs and drafts below are history, not pending work.

Last checked: 2026-12-01. The diff is `origin/live` at `dc558f2d` against upstream tag `v0.31.2`: 505 files, about 135,000 lines added and 16,600 removed. Except for entry 26, the fork PRs merged into `live` after `dc558f2d` (#87, #91 to #103) are not sorted into entries yet.

## How to use this during an upstream catch-up

A catch-up with upstream happens only when I approve it separately. Nothing in this file starts one. When I have approved a catch-up:

1. For each conflicted path, find its entry below. Search this file for the path or its folder.
2. **`keep ours`** and **`re-apply ours on upstream`**: resolve these yourself. Record each resolution in the catch-up PR.
3. **`ask owner`**: stop and ask me before you resolve it. Do the same for any conflicted path that has no entry here.
4. A test that turns red gets fixed on its merits. Never waive it or skip it ([rule g](#standing-rules)).
5. When a decision changes, update this file in the same PR. If an approved catch-up brings in upstream code that replaces a fork change, I decide whether to retire the entry.

**On conflict** means:

- `keep ours`: keep the fork's version of the path and leave upstream's change out.
- `re-apply ours on upstream`: take upstream's version, then put the fork's change back on top.
- `ask owner`: I decide.

### The merge base is not `v0.31.2` (`ask owner` before any later catch-up)

The 0.31.2 catch-up merged upstream into `fm/pp-live-catchup-0312` as `0dce2d66`, a real merge with `v0.31.2` as its second parent. Then [Fix Kody's four findings in 0.31's Gondolin and Surfaces code](https://github.com/vitalNohj/pi-pocket/pull/85) was squash-merged into `live` as `dc558f2d`, whose only parent is `fc566e53`. So `live` has the 0.31.2 tree but not its history. `git merge-base origin/live upstream/main` gives `8892071f` (v0.30.1 plus 5 commits), and a plain `git merge` sees all of 0.30.1 → 0.31.2 again.

`origin/fm/pp-live-0312-kody-fixes` has the same tree as `live` and has `v0.31.2` in its history. If I approve a later catch-up, I first decide how `live` gets that history back. Until then, nobody repairs this history.

## Standing rules

These are decided. They apply to every fork change, and to any catch-up I approve.

- **(a) The queue is never emptied by sending.** Sending or interrupting never removes anything from the queue or the steer. See [Queue](#7-the-queue-never-loses-a-message-and-its-buttons-answer-at-once).
- **(b) Runners work is owned by a separate body of work.** This covers remote computers, and the branches `feat/runners-beta`, `feat/runner-activity`, `feat/remote-addons` and `runner-batch`. An approved catch-up carries it unchanged and never reworks it. See [Runners](#3-runners-sessions-on-another-computer).
- **(c) Extension points are general.** I build them for all add-ons, never for one add-on. They ship in this fork only. I do not offer them upstream.
- **(d) One body of work, one branch and one PR.** Each body of fork work stays on its own branch and PR.
- **(e) The native Windows and macOS desktop apps live on branch `desktop-native`.** Their foundation is not chosen yet. See [Native desktop apps](#27-native-desktop-apps-on-desktop-native).
- **(f) A full rename and detach is planned.** Tanner Midd's MIT copyright notice stays. See [Rename](#28-rename-and-detach-tanner-midds-mit-notice-stays).
- **(g) Red tests get fixed on their merits.** Never waive them or skip them.

## Decisions

### 1. Access policy: people, roles, computers and folders

- **Decision:** One access policy decides who can do what: roles (viewer, user, admin, owner), computer and folder grants, per-session shares, pauses and expiry, invites, authenticators, delegated management of the server and of runners, and per-person limits. Upstream only has the owner and guests, and Pi Pocket is used by several people here.
- **Areas:**
    - Policy: `src/server/access.ts`, `src/server/rights.ts`, `src/server/roles.ts`, `src/server/admission.ts`, `src/server/approval-methods.ts`, `src/server/folder-approvals.ts`, `src/server/folder-requests.ts`, `src/server/trust-requests.ts`, `src/server/projects.ts`, `src/server/share.ts`, `src/server/totp.ts`, `src/server/server-tools.ts`, `src/server/config.ts` (people, invites, grants)
    - Sign-in and alerts: `src/server/auth.ts`, `src/server/http/sign-in.ts`, `src/server/http/push-routes.ts`, `src/server/push.ts`, `src/server/alerts.ts`, `src/server/collab.ts`, `src/server/attribution.ts`, `src/server/spend.ts`
    - Call sites: `src/server/app.ts`, `src/server/commands.ts`, `src/server/http/api.ts`, `src/server/http/conversation-routes.ts`, `src/server/linked-sessions.ts`, `src/server/extension-sessions.ts`, `src/server/extension-request.ts`, `src/server/extension-commands.ts`, `src/server/inbox.ts`, `src/server/background.ts`, `src/server/shell.ts`, `src/server/schedules.ts`, `src/server/repo-watches.ts`, `src/server/watches.ts`, `src/server/hooks.ts`, `src/server/goals.ts`, `src/server/artifacts.ts`, `src/server/upload-references.ts`, `src/server/file-policy.ts`, `src/server/workspace.ts`, `src/server/files.ts`, `src/server/room.ts`, `src/server/session-cleanup.ts`, `src/server/worktrees.ts`, `src/server/surfaces/*.ts`, `src/server/extensions/gondolin.ts`, `src/server/extensions/session-cleanup.ts`, `src/server/extensions/memory.ts`, `src/server/extensions/design/*.js`
    - Docs: `SECURITY.md`, `docs/customizing.md`, `docs/extensions/commands.md`, `docs/extensions/inbox.md`, `docs/extensions/policies/security-model.md`, the Access sections of `docs/architecture.md` and `docs/features.md`
    - Tests: `test/access*.test.ts`, `test/people-*.test.ts`, `test/rights.test.ts`, `test/role-*.test.ts`, `test/manage-*.test.ts`, `test/shares.test.ts`, `test/person-sharing.test.ts`, `test/custom-invite.test.ts`, `test/account-expiry.test.ts`, `test/computer-rights.test.ts`, `test/queued-access.test.ts`, `test/source-admission.test.ts`, `test/restart-requester.test.ts`, `test/deferred-requester.test.ts`, `test/upload-receipts.test.ts`, `test/surface-access.test.ts`, and the other test files that call `addPerson` or `giveRole`
- **On conflict:** `ask owner`. Watch for new upstream checks that test "owner or guest". They must ask the policy (`steeringUser`, `runsGlobalCommands`, `canManage`, `policy.isOwner`). Upstream security fixes (upload receipts, push bindings, Surfaces, Gondolin) are taken as they are and put under the policy. The per-file resolutions of the 0.31 catch-ups are the reference.
- **Status:** live. Fork only.
- **Since:** 2026-11-10 (`cd1e6909`), on `live` 2026-11-19 (`1c59b353`).

### 2. Access sheet, Account drawer and delegated settings

- **Decision:** One Access sheet (People, Computer, Settings) replaces upstream's People and Notifications sheets. Account → Access opens it. The Account rail shows the unread count of direct chats. Look, font and color tools, extension settings and spend follow "manages the server", not "is the owner".
- **Areas:** `web/roles.js`, `web/trust.js`, `web/folder-requests.js`, `web/sheets/access.js`, `web/sheets/access-sheet.js`, `web/sheets/access-grid.js`, `web/sheets/access-tree.js`, `web/sheets/people.js`, `web/sheets/session-share.js`, `web/sheets/session-select.js`, `web/sheets/owner-setup.js`, `web/sheets/authenticator.js`, `web/sheets/approvals.js`, `web/sheets/pages.js`, `web/sheets/computers.js`, `web/places-rail.js`, `web/sheets.js`, `web/sheets/menu.js`, `web/sheets/appearance.js`, `web/sheets/extension-inspector.js`, `web/sheets/providers.js`, `web/sheets/spend.js`, `web/signin.js`, `web/notify.js`, the Access rules in `web/style.css`
- **On conflict:** `ask owner`. Settled in the 0.31.2 catch-up:
    - `web/sheets.js`: keep the Access sheet, and leave out upstream's separate `NotificationsSheet`. Take upstream's `NAV_BESIDE` back handling.
    - `web/sheets/menu.js`: keep Share, Access, invitations and the delegated settings on upstream's menu.
    - `web/places-rail.js`: add Access, the direct-chat badge (`directUnreadTotal`) and the runners entry (`runnersOffered`) to upstream's rail.
- **Status:** live. Fork only.
- **Since:** 2026-11-24 (`b84688ba`).

### 3. Runners: sessions on another computer

- **Decision:** A computer runs `pi-pocket runner`, which connects out to the server and runs a session's tools there. The runner is its own package, `pi-pocket-runner`. This work belongs to a separate body of work ([rule b](#standing-rules)).
- **Areas:**
    - Runner package: `packages/runner/**`, `src/runner/main.ts`, `.github/workflows/runner.yml`, `bin/pi-pocket.js`, `bin/strip-types.js`
    - Server: `src/server/runner-link/**`, `src/server/runners.ts`, `src/server/runner-images.ts`, `src/server/runner-network.ts`, `src/server/runner-read.ts`, `src/server/remote-context.ts`, `src/server/background-remote.ts`, `src/server/folder-access.ts`, `src/server/pi-session-files.ts`, `src/server/local-browser.ts`, `src/server/link-limits.ts`, `src/server/repo.ts`, `src/server/reveal.ts`, `src/server/deadline.ts`, `src/server/browser/{proxy,downloads,local-servers,urls}.ts`, `src/server/design/mirror.ts`, `src/launcher/term.ts`, the `runner` and `remoteSessions` parts of `src/server/docs.ts`, `src/server/extensions/subagents.ts` and `types/pocket.d.ts`
    - Web: `web/copy-draft.js`, `web/sheets/copy.js`, `web/avatar.js` (`folderColor(path, runner)`), `web/embedder.js`, `web/host.js`, the runner state marks in `web/sessions.js` and `web/themes/pocket/theme.css` (`.state-mark:not(.remote)`)
    - Docs and build: `docs/runners.md`, `docs/embedders.md`, the runner line in `AGENTS.md`, `docs-site/src/sidebar.mjs`, `nix/package.nix`, `docker/Dockerfile`, `.gitignore` (`/packages/*/*.tgz`)
    - Tests: `test/runner*.test.ts`, `test/remote-*.test.ts`, `test/secure-link.test.ts`, `test/link-limits.test.ts`, `test/deadlines.test.ts`, `packages/runner/test/**`
- **On conflict:** `keep ours` for `packages/runner/**`, `src/server/runner-link/**` and `src/server/runners.ts`. The runner package keeps its own Pi version (1.6.0 now) and talks to the server only over its protocol. In shared files such as `src/server/app.ts`, re-apply the runner code on upstream without changing it. If upstream changes force a change to runner code itself, `ask owner`. Nine files exist twice, the same bytes in both places (`test/runner-copies.test.ts`).
- **Status:** live. Fork only. History: I offered it upstream as [Runners: sessions on another computer, through a runner that connects out](https://github.com/TannerMidd/pi-pocket/pull/312) and closed that PR on 2026-11-30, not merged. The fork PR [Runners: sessions on another computer (rebased onto beta)](https://github.com/vitalNohj/pi-pocket/pull/15) is still open against `beta`.
- **Since:** 2026-11-08 (`08517dd2`), on `live` 2026-11-18 (`788c2ab4`).

### 4. Chat with one person, and project chat

- **Decision:** People can chat with one other person, and sessions in the same folder on a computer share a project chat. Pi never sees these chats. Their text is encrypted at rest with the chat key, and old plain text is scrubbed once.
- **Areas:** `src/server/direct.ts`, `src/server/project-chat.ts`, `src/server/chat-seal.ts`, the chat routes in `src/server/http/api.ts` and `src/server/http/conversation-routes.ts`, `src/server/docs.ts` (`pocket.direct`, `pocket.project-chat`), `web/sheets/direct.js`, `web/chat.js`, the "Project chat" and "Chat with one person" sections of `docs/architecture.md`, `test/direct-chat*.test.ts`, `test/project-chat*.test.ts`
- **On conflict:** `ask owner`. `web/sheets/direct.js` uses `{ log }` from upstream's `useFollowLog`.
- **Status:** live. Fork only.
- **Since:** 2026-11-23 (`76c94b14`).

### 5. Synced pinned sessions

- **Decision:** A person can keep their pinned sessions on the server, so that every device shows the same pins. Each browser turns it on for itself.
- **Areas:** `src/server/pinned-sessions.ts`, `src/server/docs.ts` (`pocket.pinned-sessions`), the pins part of `web/theme.js`, the switch in `web/sheets/people.js`, `test/pinned-sessions*.test.ts`
- **On conflict:** `ask owner`.
- **Status:** live. Fork only.
- **Since:** 2026-11-20 (`b43bb6a0`, merged `399ebc5a`).

### 6. Keep warm

- **Decision:** After a run ends, Pi Pocket can send the session's last request again before its prompt cache expires. The next message then reads the cache instead of writing it again. The owner sets the limits, and can let a user turn it on for a session.
- **Areas:** `src/server/keep-warm.ts`, `src/server/keep-warm-store.ts`, `src/server/idle-plan.ts`, `src/server/model-cache-facts.ts`, `src/server/cache-keeper.ts`, `src/server/config.ts` (`KeepWarmTime`), `src/server/docs.ts` (`keepWarm`), `web/sheets/keep-warm.js`, the Keep warm card in `web/sheets/menu.js`, `test/keep-warm*.test.ts`, `test/cache-keeper.test.ts`
- **On conflict:** `ask owner`. It spends tokens, so its limits are mine to choose.
- **Status:** live. Fork only. History: I offered it upstream as [Keep warm: keep a session's prompt cache alive after its run ends](https://github.com/TannerMidd/pi-pocket/pull/278). Upstream closed it as stale on 2026-11-30, not merged. I do not rebase or offer it again.
- **Since:** 2026-11-04 (`4a4cb529`), on `live` 2026-11-18 (`b247502f`).

### 7. The queue never loses a message, and its buttons answer at once

- **Decision:** Sending or interrupting never removes anything from the queue or the steer ([rule a](#standing-rules)). Queue cards follow the server's queue. Each button shows its result on click and rolls back if the server refuses. Edit works while another message is sending. An opened waiting item scrolls to show its start.
- **Areas:** `web/composer.js`, `web/store.js` (`actOnQueued`, `actions.move`), the queue parts of `src/server/commands.ts` and `src/server/room.ts`, the queue card rules in `web/style.css`, `test/queue-move-ui.test.ts`, `test/composer-focus-ui.test.ts`
- **On conflict:** `ask owner`. Settled in the 0.31.2 catch-up:
    - `web/store.js` `actions.move`: keep ours. It sends a move through `actOnQueued` with `change: { mode }`. Upstream's separate optimistic `move` would apply the mode twice.
    - `test/queue-move-ui.test.ts`: keep ours, and take upstream's `issueUpload` step for attachments.
- **Status:** live. Upstream merged [Keep queued messages when the composer interrupts](https://github.com/TannerMidd/pi-pocket/pull/299). Upstream ported [Show confirmed queue moves without waiting for session events](https://github.com/TannerMidd/pi-pocket/pull/356) into its 0.31 release branch. The rest is fork only. History: the fork draft [Show queue card actions before the server replies](https://github.com/vitalNohj/pi-pocket/pull/41) and branch `fm/pp-expand-scroll` were prepared for upstream and are not posted.
- **Since:** 2026-11-20 ([#33](https://github.com/vitalNohj/pi-pocket/pull/33)), then [#38](https://github.com/vitalNohj/pi-pocket/pull/38), [#40](https://github.com/vitalNohj/pi-pocket/pull/40), [#42](https://github.com/vitalNohj/pi-pocket/pull/42) and `99b4cb06` (2026-11-25).

### 8. Undo and Retry for the last message

- **Decision:** Undo opens a session from just before the last message, archives the original, and puts the message and its files back in the box. When Pi's answer failed, it reads Retry. It shows greyed out, with the reason, where it cannot be used.
- **Areas:** the Undo parts of `src/server/commands.ts`, `src/server/app.ts`, `src/server/http/api.ts` and `src/server/http/conversation-routes.ts`, `web/sheets/message.js`, `web/composer.js`, `web/store.js`, `test/undo-ui.test.ts`, `test/undo-access.test.ts`
- **On conflict:** `ask owner`. Undo restores each verified upload receipt on its own (upstream's upload receipts since 0.31).
- **Status:** live. Fork only. History: I offered it upstream as [Undo the last message: a session without it, the message back in the box, the original archived](https://github.com/TannerMidd/pi-pocket/pull/387) and closed that PR on 2026-11-25, not merged. The fork PR [Add Undo for the last message in a session](https://github.com/vitalNohj/pi-pocket/pull/21) is open against `base/0.31.0`.
- **Since:** 2026-11-17 (`7df995cf`), on `live` 2026-11-18 (`6fdffcee`).

### 9. Model limits hold only the model that hit them

- **Decision:** A usage limit pauses only the provider and model that hit it, because one provider can route to several accounts. Overloads get short retries. A known window of days is checked again within the owner's wait budget.
- **Areas:** `src/server/limit-gate.ts`, `src/server/limits.ts`, `src/server/projection.ts`, `web/peeks.js`, `web/notify.js`, `test/limit-gate.test.ts`, `test/limits.test.ts`, `test/limit-wait.test.ts`, `test/provider-wait.test.ts`
- **On conflict:** `ask owner`. Upstream 0.31.3 also changes `src/server/limit-gate.ts` and `src/server/limits.ts`.
- **Status:** live. The part that keeps conversation failures out of shared retry gates is [upstreamed](#upstreamed). The per-model part is fork only. History: branch `upstream/per-model-limits` was prepared for upstream and is not posted. Upstream's [Keep Claude Fable limits scoped to the model](https://github.com/TannerMidd/pi-pocket/pull/370) covers only Fable.
- **Since:** 2026-11-24 ([#43](https://github.com/vitalNohj/pi-pocket/pull/43)).

### 10. Sessions open from memory: session cache, cold reads and read-ahead

- **Decision:** A tab keeps sessions ready to open. A press, or 80 ms of hover, starts a cold read. When idle, the tab reads ahead the sessions I am likely to open next. Kept sessions draw without rebuilding unchanged Markdown. "Draw only rows near the screen" is an experimental Appearance switch, off by default.
- **Areas:** `web/store.js` (`sessionReadEvents`, `queueIdleReads`, `sessionOrder`), `web/session-cache.js`, `web/near-rows.js`, `web/transcript.js`, `web/markdown-ext.js`, `web/extension-ui.js`, `web/session-tabs.js`, `web/linked-sessions.js`, `web/subagents.js`, `web/subagents-board.js`, `web/sessions.js`, `web/sheets/appearance.js`, `src/server/room.ts`, `src/server/projection.ts`, `src/server/http/conversation-routes.ts` (`first-view`), `src/server/http/events.ts`, `src/server/build.ts`, `docs/open-measurements.md`, `docs/draw-measurements.md`, `scripts/perf/draw-measure.mjs`, `test/session-cache-ready-ui.test.ts`, `test/session-open-ui.test.ts`, `test/open-read.test.ts`
- **On conflict:** `re-apply ours on upstream`. Settled in the 0.31.2 catch-up:
    - Places removed `sessionOrder`. Keep the fork's `sessionOrder` on top of `workspaceOrder`: the numbered order first, then every other session that is not archived (`7f5b8eb3`). Without it, the app fails with `ReferenceError: sessionOrder is not defined`.
    - `web/linked-sessions.js`: take upstream's rewrite, and add `sessionReadEvents(lead.id)` to the family lead row.
    - `ask owner` if upstream changes the Appearance switch or the loading screen.
- **Status:** live. Fork only. Upstream has the loading screen ([upstreamed](#upstreamed)).
- **Since:** 2026-11-25 (`e7c097ba`), then [#79](https://github.com/vitalNohj/pi-pocket/pull/79) and [#81](https://github.com/vitalNohj/pi-pocket/pull/81) (2026-11-30).

### 11. The reading position survives a reload

- **Decision:** With the session cache on, each tab keeps a small bookmark of where I read, so a reload returns there or keeps following the bottom.
- **Areas:** the bookmark parts of `web/store.js` and `web/transcript.js`, `test/session-scroll-ui.test.ts`
- **On conflict:** `ask owner`. It changes where a reload opens. Watch that it waits for a real transcript viewport before it restores a distance.
- **Status:** live. Fork only. History: branch `upstream/scroll-bookmark` was prepared for upstream and is not posted.
- **Since:** 2026-11-20 ([#35](https://github.com/vitalNohj/pi-pocket/pull/35)).

### 12. First reply text goes out sooner

- **Decision:** The first reply text and a newly stored tool result get a 25 ms deadline instead of the 90 ms batch. In a paired test, the first text came 67 ms sooner at the median.
- **Areas:** `src/server/room.ts`, the room timing table in `docs/architecture.md`, `test/room-stream.test.ts`, `test/room-latency.mjs`
- **On conflict:** `ask owner`. No catch-up has settled a conflict here yet. Watch that later text still uses the 90 ms batch.
- **Status:** live. Fork only. History: branch `fm/pp-first-text-sooner-upstream` was prepared for upstream and is not posted.
- **Since:** 2026-11-20 ([#37](https://github.com/vitalNohj/pi-pocket/pull/37)).

### 13. Changes shows sooner after a tool turn

- **Decision:** The visible Changes tab refreshes 250 ms after a tool turn, not 1,200 ms, and runs one list request at a time per session.
- **Areas:** `web/diff.js`, `web/files-panel.js`, `test/changes-refresh-ui.test.ts`, `test/changes-refresh-fixture.ts`, `test/perf/changes-refresh.mjs`, `test/perf/README.md`
- **On conflict:** `ask owner`. No catch-up has settled a conflict here yet. Upstream still waits 1,200 ms.
- **Status:** live. Fork only. History: branch `fm/pp-changes-refresh-fast-upstream` was prepared for upstream and is not posted.
- **Since:** 2026-11-20 ([#36](https://github.com/vitalNohj/pi-pocket/pull/36)).

### 14. A failed reply shows its time

- **Decision:** A model error with no reply actions shows the reply's time under it. Layout → Message time still decides whether times show.
- **Areas:** `web/transcript.js`, `test/mobile-ui.test.ts`
- **On conflict:** `ask owner`. It changes what the transcript shows.
- **Status:** live. Fork only. History: a wider version on branch `fm/pp-end-time-upstream` was prepared for upstream and is not posted.
- **Since:** 2026-11-20 ([#34](https://github.com/vitalNohj/pi-pocket/pull/34)).

### 15. Work map instead of the branch picker

- **Decision:** A Work map board picks sessions or branches by repository and shows what each worked in, on five maps. It replaces upstream's branch picker.
- **Areas:** `web/branch-board.js`, `web/work-maps/**`, `src/server/work-map.ts`, `web/sheets/branch.js` (deleted), and its callers `web/app.js`, `web/launcher.js`, `web/commands.js`, `web/diff.js`, `web/sheets/menu.js`, `test/work-map*.test.ts`
- **On conflict:** `keep ours` for `web/sheets/branch.js`: it stays deleted, and upstream's changes to the old picker are not carried over. `ask owner` for anything else in this area.
- **Status:** live. Fork only. The macOS path fix ([Work map: credit macOS temporary and volume paths to the right worktree](https://github.com/vitalNohj/pi-pocket/pull/46)) is already on `live` through #85. That PR is still open.
- **Since:** 2026-11-23 (`0d533ecd`).

### 16. Folder paths on any computer, and the folder picker

- **Decision:** One set of path rules works for this server and for each runner, on POSIX or Windows. Windows drives come as `roots`. The folder picker is taller, keeps "Runs on" pinned, and draws long lists in steps.
- **Areas:** `src/server/paths.ts` (`expandHome`), the folder listing in `src/server/http/api.ts` (`machineRoots`), `web/folder-paths.js`, `web/folder-cache.js`, `web/folder-listings.js`, `web/folder-rows.js`, `web/sheets/folder.js`, `src/server/folder-favorites.ts`, `test/folder-paths.test.ts`, `test/folder-picker*.test.ts`, `test/folder-cache.test.ts`. Upstream's `web/sheets/paths.js`, `web/sheets/paths.d.ts` and `test/fs-drives.test.ts` are deleted here.
- **On conflict:** `keep ours`. Settled in the 0.31.2 catch-up:
    - `src/server/paths.ts`: keep the fork's `expandHome(written, home, paths)`. Upstream's one-argument callers work with it.
    - `src/server/http/api.ts`: keep the `roots` listing. Leave out upstream's `drives` probe, which lists the same drives twice and only for this server.
    - `web/sheets/folder.js`: keep the fork's picker. Take upstream's un-nested pin button (`fp-place-row`).
    - Leave out upstream's `web/sheets/paths.js`, `paths.d.ts`, `recentLabels` and `test/fs-drives.test.ts`.
    - `test/folder-paths.test.ts`: keep ours.
- **Status:** live. Fork only.
- **Since:** 2026-11-23 (`88fc1ff6`, `a3239361`). Resolutions from 2026-11-30.

### 17. Quote passages from files and artifacts

- **Decision:** Reply and Ask PiP work on text selected in a file or an artifact, as they do on Pi's replies, with the file named.
- **Areas:** `web/quote-box.js`, `web/quote-reply.js`, `web/quote-text.js`, `web/quote-text.d.ts`, `web/artifact-bridge.js`, `web/pip.js`, `web/sheets/file.js`, `web/sheets/viewers.js`, `src/server/http/artifacts.ts`, `test/quote-*.test.ts`, `test/artifact-bridge-ui.test.ts`, `test/artifact-inline.test.ts`
- **On conflict:** `ask owner`.
- **Status:** live. Fork only.
- **Since:** 2026-11-25 (`2d00ae23`, merged `eb413769`).

### 18. A lesson shows only at its newest call

- **Decision:** When several calls name the same lesson, only the newest one shows its card. Upstream shows it at every call.
- **Areas:** `web/transcript.js` (`LESSON_CARDS = { newestOnly: true }`; upstream has `false`)
- **On conflict:** `ask owner`.
- **Status:** live. Fork default only. The folded lessons feature itself is [upstreamed](#upstreamed).
- **Since:** 2026-11-23 (`98fba2a7`).

### 19. Browser screenshots to a file

- **Decision:** The browser tool can save a screenshot to a file in the session's folder, at full resolution or of one element, through the session's own environment. A screenshot with a path counts as a write in plan mode.
- **Areas:** `src/server/browser/screenshots.ts`, `src/server/browser/page.ts`, `src/server/browser/page-scripts.ts`, `src/server/extensions/browser.ts`, `src/server/extensions/plan.ts`, `test/browser-screenshots.test.ts`, `test/runner-browser.test.ts`
- **On conflict:** `ask owner`. It writes files from a tool.
- **Status:** live. The fork PR [Browser: save a screenshot to a file, at full resolution, or of one element](https://github.com/vitalNohj/pi-pocket/pull/20) is still open, but its work is on `live`. Fork only.
- **Since:** 2026-11-10 (`e4238e34`), on `live` 2026-11-18 (`4654dde4`).

### 20. Browser process and page title fixes

- **Decision:** A process that outlives the browser no longer holds the server's pipes. A page's title is read when its load ends.
- **Areas:** `src/server/browser/cdp.ts`, `src/server/browser/page.ts`, `test/browser-exit.test.ts`, `test/browser.test.ts`
- **On conflict:** `ask owner`. No catch-up has settled a conflict here yet. If upstream fixed the same bug, I may take upstream's fix and retire ours.
- **Status:** live. Fork only.
- **Since:** 2026-11-13 (`b442b9d0`) and 2026-11-25 (`62efffb1`).

### 21. ESLint refuses unused code in `web/`

- **Decision:** ESLint gives `web/**/*.js` the unused-code check that TypeScript gives the rest.
- **Areas:** `eslint.config.js`, the code style line in `AGENTS.md`, the `npm run lint` sentence in `README.md`
- **On conflict:** `re-apply ours on upstream`. For `README.md`, take upstream's text and keep the words "and unused code in `web/`".
- **Status:** live. Fork only.
- **Since:** 2026-11-16 (`ba8db8de`).

### 22. Extension point: files kept beside Pi's session files

- **Decision:** `host.registerPiSessionCompanion` lets an extension carry its own file into a session continued from Pi. "Pi notes" is the example. This is a general extension point ([rule c](#standing-rules)).
- **Areas:** `src/server/pi-sessions.ts`, `src/server/host.ts`, `src/server/commands.ts`, `types/pocket.d.ts` (`PiSessionCompanion`, `PiSessionContinued`), `docs/extensions/pi-session-companions.md`, `docs/examples/pi-notes.ts`, `docs/extensions.md`, `docs/extensions/reference/host.md`, `web/sheets/pi-sessions.js`, `test/pi-sessions.test.ts`, `test/docs-examples.test.ts`
- **On conflict:** `ask owner`. It is a public extension API. Upstream 0.31.3 also changes `src/server/pi-sessions.ts`.
- **Status:** live. Fork only. History: I offered it upstream as [Pi sessions: extensions can carry files kept beside Pi's session files](https://github.com/TannerMidd/pi-pocket/pull/262). That PR is still open there, and I do not follow it up.
- **Since:** 2026-11-02 (`ee6c7cdc`), on `live` 2026-11-18 (`64b40c26`).

### 23. Extension point: linked-session run reports per child

- **Decision:** `report: "all" | "none"` on a linked-session start lets an extension with its own result channel turn off automatic run reports for that child. The choice is kept with the child across restarts.
- **Areas:** `src/server/linked-sessions.ts`, `src/server/host.ts`, `src/server/docs.ts` (`linkedFrom.report`), `types/pocket.d.ts`, `docs/extensions/linked-sessions.md`, `docs/extensions/reference/host.md`, `docs/extensions/reference/web.md`, `test/linked-session-reports.test.ts`
- **On conflict:** `ask owner`. Upstream merged [Linked sessions: a lead can turn off run-end answers (linkedSessions.reports)](https://github.com/TannerMidd/pi-pocket/pull/297), one setting per lead. I decide whether the per-child choice is still needed, or whether I retire it.
- **Status:** live. The fork PR [Let extensions opt out of linked-session run reports](https://github.com/vitalNohj/pi-pocket/pull/18) was closed. Fork only. History: an upstream draft was prepared and is not posted.
- **Since:** 2026-11-08 (`e9918c46`), on `live` 2026-11-18 (`d79ee5d0`).

### 24. Fixes to upstream 0.31 code found in review

- **Decision:** I fixed the findings of the 0.31.2 catch-up review in upstream code:
    - Gondolin: no crash when git exits before it reads a patch. Sandbox workspaces are saved before the module cleanup limit at stop (5 s).
    - Surfaces: a press that another field stops keeps a valid draft. TextField patterns use RE2 (`re2js`), in linear time.
    - A computer manager's session remove runs in the request, not as the owner's job.
    - Windows drive paths in favorites. macOS paths in the Work map.
    - Transcript: the jump button and the entrance motion stay out of scroll measurements.
    - Tests: CPU-time timing for relay parsing, and fixtures that do not depend on Chromium, Finder or unrelated events.
- **Areas:** `src/server/extensions/gondolin/patch.ts`, `src/server/app.ts` (`close`, `disposeWorkspace`), `src/server/surfaces/validate.ts`, `web/surfaces.js`, `web/index.html` (the `re2js` import), `src/server/http/assets.ts` (`re2js.mjs`), `src/server/extensions/session-cleanup.ts`, `src/server/folder-favorites.ts`, `src/server/work-map.ts`, `web/transcript.js`, `web/style.css`, `web/store.js`, `test/gondolin.test.ts`, `test/surfaces*.test.ts`, `test/relay-feeds.test.ts`, `test/helpers.ts`, `test/remote-*.test.ts`, `test/runner.test.ts`, `test/mobile-ui.test.ts`, `test/session-*-ui.test.ts`, `test/work-map-paths.test.ts`
- **On conflict:** `ask owner`. These touch access, sandboxes and the transcript. If upstream fixed the same finding in its own way, I may take upstream's fix and retire ours.
- **Status:** live. Fork only. History: upstream drafts were written and are not posted.
- **Since:** 2026-12-01 ([#85](https://github.com/vitalNohj/pi-pocket/pull/85)).

### 25. Dependencies, the Pi version and packaging

- **Decision:** The fork uses upstream's version and Pi packages. It also keeps `@earendil-works/pi-env` as a direct dependency at the same Pi version, the runner as an npm workspace and optional dependency, `ws`, and `re2js`.
- **Areas:** `package.json`, `package-lock.json`, `tsconfig.json`, `packages/runner/package.json`
- **On conflict:** `re-apply ours on upstream`. Settled in the 0.31.2 catch-up:
    - `package.json`: take upstream's version and every `@earendil-works/*` version, and move `@earendil-works/pi-env` to the same version. Otherwise npm installs two Pi versions.
    - `package-lock.json`: regenerate it from the merged `package.json` with `npm install --package-lock-only`, then check with `npm ci`.
    - `tsconfig.json`: take upstream's includes and keep `packages/*/src/**/*.ts` and `packages/*/test/**/*.ts`.
    - `packages/runner/package.json`: do not change it ([entry 3](#3-runners-sessions-on-another-computer)).
    - Move the fork's own code to new Pi APIs, as with `conversation.submit` → `conversation.admit` for Pi 1.7.
- **Status:** live.
- **Since:** 2026-11-30 (`0dce2d66`).

### 26. Desktop spacing as in 0.30.1

- **Decision:** Pi Pocket 0.31 made the desktop cramped. On desktop only, I bring back the narrower sidebar (312 px), 36 px session rows with one-line titles, the session menu as a dropdown that floats over the page, and the 36 px ⋯ menu button. The phone layout stays as 0.31 has it.
- **Areas:** `web/theme.js` (`SIDEBAR_WIDTH`), `web/places-rail.css` (the `@container sessions (min-width: 280px)` row block), `web/themes/pocket/theme.css`, `web/sheets.js` (the "beside" mode), `web/navigation-layout.css`, `web/sheets/menu.js` (`MenuFrame`)
- **On conflict:** `ask owner`.
- **Status:** live. Fork only.
- **Since:** 2026-12-01 ([#88](https://github.com/vitalNohj/pi-pocket/pull/88)).

### 27. Native desktop apps on `desktop-native`

- **Decision:** The native Windows and macOS apps (WebView2 window, installers, updates, offline dictation, local server settings) live on branch `desktop-native`, not on `live` ([rule e](#standing-rules)). Their foundation is still open.
- **Areas:** on `desktop-native` only: `packaging/windows/**`, `packaging/macos/**`, `packaging/desktop/**`, `test/desktop/**`, the desktop parts of `src/launcher/main.ts`, the embedder bridge, dictation, and the installer jobs in `.github/workflows/**`.
- **On conflict:** none of this belongs on `live`. If it shows up in a `live` catch-up, leave it out. In a `desktop-native` catch-up, `ask owner`.
- **Status:** experimental. Open PRs: [Open a server behind a separate sign-in page as Pi Pocket after sign-in](https://github.com/vitalNohj/pi-pocket/pull/82) and [Keep recent dictations in the native desktop app](https://github.com/vitalNohj/pi-pocket/pull/73).
- **Since:** 2026-11-26 ([#44](https://github.com/vitalNohj/pi-pocket/pull/44)).

### 28. Rename and detach; Tanner Midd's MIT notice stays

- **Decision:** A full rename and detach from upstream is planned. The MIT copyright notice of Tanner Middleton stays in `LICENSE` and in every copy of it.
- **Areas:** `LICENSE` (same as upstream now), `packages/runner/LICENSE`
- **On conflict:** `keep ours` for the copyright notice: never remove it. `ask owner` for the rename itself.
- **Status:** planned.
- **Since:** decided before 2026-12-01.

## Changes made inside merge commits

These six differences have no commit of their own. They came in with a merge, and each belongs to an entry above:

- `src/server/deadline.ts` and `test/deadlines.test.ts`: the quiet limit does not count while a linked computer is offline. They came in with `d1cb4e42` ("Merge main (0.29.0) into the runner work"). [Entry 3](#3-runners-sessions-on-another-computer).
- `docs/extensions/inbox.md`: a delivery is a task of the session and follows its tasks rule. It came in with `6cd95608` ("Merge the runners PR … into the access policy"). [Entry 1](#1-access-policy-people-roles-computers-and-folders).
- `web/sheets/paths.js`, `web/sheets/paths.d.ts` and `test/fs-drives.test.ts`: deleted by the 0.31.2 catch-up resolution (`0dce2d66`). [Entry 16](#16-folder-paths-on-any-computer-and-the-folder-picker).

## Unexplained differences

None. Every changed file in `v0.31.2..origin/live` is tied to an entry above. Many test files changed in the 0.31.2 catch-up so that they set up people and upload receipts as the fork needs (entries 1 and 24).

## Upstreamed

History: these fork changes were offered earlier and are in upstream now. They are not decisions anymore.

- [Subagents bar: hide a finished subagent's row with its ×](https://github.com/TannerMidd/pi-pocket/pull/389)
- [Keep a waiting lesson in sight when its activity group folds](https://github.com/TannerMidd/pi-pocket/pull/386)
- [Expose read-only approval snapshots and events to extensions](https://github.com/TannerMidd/pi-pocket/pull/351)
- [Relay: never send a .env file such as prod.env](https://github.com/TannerMidd/pi-pocket/pull/350)
- [Relay: a connector delete that is not written says so](https://github.com/TannerMidd/pi-pocket/pull/349)
- [Held messages: one withdrawn while Send runs does not go](https://github.com/TannerMidd/pi-pocket/pull/348)
- [Keep conversation failures out of shared retry gates](https://github.com/TannerMidd/pi-pocket/pull/347)
- [Show confirmed queue moves without waiting for session events](https://github.com/TannerMidd/pi-pocket/pull/356) (ported to the 0.31 release branch)
- [Opening a session: bring back the loading screen for a session kept nowhere](https://github.com/TannerMidd/pi-pocket/pull/333) (in 0.30.0)
- [Opening a session: show what the tab has at once, on a reload and on a first visit](https://github.com/TannerMidd/pi-pocket/pull/280) (in 0.29.0)
- [Reply: stack quotes in the message box, each one piece, with a choice of look](https://github.com/TannerMidd/pi-pocket/pull/306)
- [Public links: a slow form no longer leaves a 60 s timer behind](https://github.com/TannerMidd/pi-pocket/pull/304)
- [Schedules: a status line pill with a countdown, an editor, and Pause in the Schedules sheet](https://github.com/TannerMidd/pi-pocket/pull/303) (in 0.29.0)
- [Fix swipe back looping into a subagent after Back to main session](https://github.com/TannerMidd/pi-pocket/pull/302) (in 0.29.0)
- [Memory: a wide sheet whose This project / Everywhere switch filters the list](https://github.com/TannerMidd/pi-pocket/pull/301)
- [Keep queued messages when the composer interrupts](https://github.com/TannerMidd/pi-pocket/pull/299)
- [Subagents: let extensions give a tool to every subagent](https://github.com/TannerMidd/pi-pocket/pull/296)
- [Providers: images, thinking levels, context, and price for OpenAI-compatible models](https://github.com/TannerMidd/pi-pocket/pull/287)
- [Server: configurable idle keep-alive (PI_POCKET_KEEPALIVE_SECONDS) for reverse proxies](https://github.com/TannerMidd/pi-pocket/pull/284)
- [Pi asks: keep unsent answers, and a calmer card layout](https://github.com/TannerMidd/pi-pocket/pull/282)
- [Each session remembers the panel it showed](https://github.com/TannerMidd/pi-pocket/pull/274)
- [Subagents: show the model each one runs on](https://github.com/TannerMidd/pi-pocket/pull/273)
- [Ask PiP about a passage, with the session it came from](https://github.com/TannerMidd/pi-pocket/pull/271)
- [Embedders: Pi Pocket knows nothing of the app around it, and the embedder names its own menu group](https://github.com/TannerMidd/pi-pocket/pull/270)
- [Appearance → PiP: Floating or Board](https://github.com/TannerMidd/pi-pocket/pull/268)
- [Notes: keep an unsaved edit until it is saved or cancelled](https://github.com/TannerMidd/pi-pocket/pull/267)
- [Message box: save drafts per person, and clear them on sign-out](https://github.com/TannerMidd/pi-pocket/pull/266)
- [Pi sessions: continue big ones whole, and preview them from the end of their file](https://github.com/TannerMidd/pi-pocket/pull/261)
- [Let an extension start a new session](https://github.com/TannerMidd/pi-pocket/pull/258)
- [Home: a menu button, top right](https://github.com/TannerMidd/pi-pocket/pull/256)
- [Providers: OpenAI-compatible endpoints](https://github.com/TannerMidd/pi-pocket/pull/255)
- [Desktop apps: a bridge for badge, tray and notifications, and room for the window's buttons](https://github.com/TannerMidd/pi-pocket/pull/251)
- [Extensions: a run that gives up says so](https://github.com/TannerMidd/pi-pocket/pull/248)
- [Let an extension stop or archive a linked session](https://github.com/TannerMidd/pi-pocket/pull/247)
- [Message box: send attached images faster, keep them across reloads, dim while sending](https://github.com/TannerMidd/pi-pocket/pull/236)
- [Running now: a board with a schedule timeline and a session matrix](https://github.com/TannerMidd/pi-pocket/pull/232)
- [Appearance switch for Reply to a passage](https://github.com/TannerMidd/pi-pocket/pull/209)
- [Queued messages: the open message's buttons as a quiet row at its right](https://github.com/TannerMidd/pi-pocket/pull/208)
- [Let an extension present its own inputs in the transcript (`web.presentEntry`)](https://github.com/TannerMidd/pi-pocket/pull/203)
- [Show code in people's messages: `spans` and ``` fences](https://github.com/TannerMidd/pi-pocket/pull/201)
- [Switch sessions without reconnecting, and cache opened sessions in the tab](https://github.com/TannerMidd/pi-pocket/pull/199)
- [Queued messages: Edit takes your own back into the message box](https://github.com/TannerMidd/pi-pocket/pull/194)
- [Right-click menu for session rows](https://github.com/TannerMidd/pi-pocket/pull/193)
- [Show a read's image only when its call is opened](https://github.com/TannerMidd/pi-pocket/pull/191)
- [Open a session faster](https://github.com/TannerMidd/pi-pocket/pull/142) and [Back to the session list without the flicker](https://github.com/TannerMidd/pi-pocket/pull/141) (in 0.21.0)
- [Open a session in two parts: newest rows light, then whole](https://github.com/TannerMidd/pi-pocket/pull/124) and [Open a long session fast](https://github.com/TannerMidd/pi-pocket/pull/122) (in 0.20.0)
- [Queued messages: tap one open to move it to Steer or Queue, or send it now as an Interrupt](https://github.com/TannerMidd/pi-pocket/pull/123)
- [Appearance: fonts for themes, and any text size](https://github.com/TannerMidd/pi-pocket/pull/115)
- [Show thinking: read Pi's current thought above the live line](https://github.com/TannerMidd/pi-pocket/pull/80)
- [Session list: the folder square shows the session's state](https://github.com/TannerMidd/pi-pocket/pull/78)
- [Plan mode: let tools their extension marks read-only run](https://github.com/TannerMidd/pi-pocket/pull/76)

## Branches on origin

On 2026-12-01, origin had 248 branches besides `live`. "Merged" means the branch head is in `live`'s history.

- **Merged into `live` (64):** `backup/runners-upstream-pre-scrub`, `base/0.29.0`, `client-sync`, `desktop-bridge`, `fast-image-send`, `feat/ask-pip-quote`, `feat/draw-fixes`, `feat/embedder-agnostic`, `feat/keep-warm-upstream`, `feat/keepalive-seconds`, `feat/memory-scope-filter`, `feat/open-read`, `feat/per-session-panels`, `feat/pi-session-companions`, `feat/provider-model-caps`, `feat/reply-stacking`, `feat/session-cache-ready`, `feat/subagent-model`, `fix/access-drill4`, `fix/big-pi-sessions`, `fix/body-read-timer`, `fix/notes-keep-unsaved`, `fix/parent-button-back`, `fix/session-loading-screen`, `fix/signout-clears-drafts`, `fm/pp-029-clean`, `fm/pp-approvals-api`, `fm/pp-entry-presentation`, `fm/pp-ext-start-session-upstream`, `fm/pp-linked-report-policy`, `fm/pp-queue-interrupt-keep`, `fm/pp-queue-optimistic`, `fm/pp-quote-files-artifacts`, `fm/pp-subagent-tools`, `home-menu`, `live-0.28`, `merge/draw-fixes-onto-live`, `merge/open-read-and-draw`, `merge/open-read-onto-live`, `merge/perf-build-onto-live`, `merge/server-access-pr312`, `merge/session-cache-onto-live`, `openai-compatible-providers`, `perf/runner`, `queued-actions-style`, `queued-edit`, `quote-reply-toggle`, `read-image-collapsed`, `running-board`, `session-context-menu`, `upstream-main-0.28`, `upstream-main-base`, `upstream/approvals-api`, `upstream/ask-answers-kept`, `upstream/conversation-retry-gates`, `upstream/held-withdraw-race`, `upstream/linked-stop-archive`, `upstream/open-session-at-once`, `upstream/pip-board`, `upstream/relay-delete-persist`, `upstream/relay-secret-upload`, `upstream/run-failed-signal`, `upstream/schedules-editor`, `user-code-spans`
- **Squash-merged into `live` (13).** The PR merged, but git does not see the branch head in `live`: `fm/pp-029-upstream-bugs`, `fm/pp-changes-refresh-fast`, `fm/pp-end-time`, `fm/pp-first-text-sooner`, `fm/pp-limit-overload-scope`, `fm/pp-live-0312-kody-fixes`, `fm/pp-move-to-queue`, `fm/pp-open-on-touch`, `fm/pp-queue-actions-confirm`, `fm/pp-queue-edit-during-send`, `fm/pp-read-ahead-likely-2`, `fm/pp-runner-read-batch`, `fm/pp-scroll-bookmark`
- **Native desktop, merged into `desktop-native` or on it (34), not in `live`:** `desktop-native`, `base/0.31.0`, `feat/folded-lessons-upstream`, `feat/hide-finished-subagents`, and the `fm/pp-native-*` branches of the merged desktop PRs.
- **Not merged, with an open PR:** `feat/browser-screenshot-file` ([#20](https://github.com/vitalNohj/pi-pocket/pull/20), work already on `live`), `feat/undo-last-message` ([#21](https://github.com/vitalNohj/pi-pocket/pull/21), work already on `live`), `feat/runners-beta` ([#15](https://github.com/vitalNohj/pi-pocket/pull/15)), `fm/pp-queue-optimistic-upstream` ([#41](https://github.com/vitalNohj/pi-pocket/pull/41), draft), `fm/pp-native-work-map-paths` ([#46](https://github.com/vitalNohj/pi-pocket/pull/46), work already on `live`), `fm/pp-native-b4-signin` ([#82](https://github.com/vitalNohj/pi-pocket/pull/82)), `fm/pp-native-i4-recent-dictations` ([#73](https://github.com/vitalNohj/pi-pocket/pull/73))
- **Not merged, earlier upstream drafts (history, not to be posted):** `upstream/per-model-limits`, `upstream/scroll-bookmark`, `fm/pp-first-text-sooner-upstream`, `fm/pp-changes-refresh-fast-upstream`, `fm/pp-end-time-upstream`, `fm/pp-expand-scroll`, `upstream/queue-actions-confirm`, `upstream/move-to-queue`
- **Not merged, runners work carried unchanged ([rule b](#standing-rules)):** `feat/runners-beta`, `feat/runner-activity`, `feat/remote-addons`, `runner-batch`, and the earlier runner branches (`feat/runner-*`, `feat/remote-*`, `feat/runners-*`, `drill/runner*`, `fix/runner-*`, `live-runner`, `remote-runner`, `runner-browser`, `runners-upstream-read-batch`)
- **Not merged, backups (25):** `backup/*` except `backup/runners-upstream-pre-scrub`
- **Not merged, other:** old `live` snapshots (`live-0.27`, `live-before-0.21`, `live-next`, `live-rebuild`, `live-server-access`, `fm/pp-live-029`, `fm/pp-live-beta-sync`, `fm/pp-live-catchup-0312`), `beta`, `main`, `release/0.28.0`, `gh-pages`, measurement and profile branches (`perf/*`), screenshot and asset branches (`*-screenshots`, `pr-assets*`), and earlier work that later landed in another form.
