# Starting and messaging sessions

A tool can start a session from the session that it runs in, send messages between such sessions, and stop or archive one. Agent Teams does this ([agent-teams.ts](../../src/server/extensions/agent-teams.ts)). A team or orchestration extension uses the same calls. Use `host.linkedSessions`. Its members are in [the host reference](reference/host.md).

**Experimental** in 0.14: it can change in a minor release, but never in a patch release ([API stability](policies/api-stability.md#experimental)).

## What a linked session is

A linked session is an ordinary session. The session list shows it under its lead, initially the session that started it (the source).

- It works on the source's computer unless the extension names another. It works in `cwd` when supplied. Since 0.33.0, with `worktree: true` it works in a git worktree of its own made from that folder.
- It starts with a copy of the source's agent settings. It does not get the source's history, plan mode, or budget. The source's budget covers it (see [Limits of a team](#limits-of-a-team)).
- The link (`linkedFrom` in its session entry) gives no access, and owns nothing.

## Start a session

`start(source, { title?, message, model?, thinking?, cwd?, computer?, worktree?, extraFolders?, extraFiles?, report? }, key, signal?)` makes the session, and sends `message` to it as its first message. It returns `{ session, address }`: the id of the new session, and the source's address for it.

- Since 0.33.0, `worktree: true` makes the session in a git worktree of its own, as a person's worktree session is made (`SessionCommands.inPlace`), and stores it in its session entry. The result then has `worktree: { path, branch }`. The first message gets one line that names the branch, says that ignored files (such as `node_modules`) are not there, and asks it to commit there before it answers. Its run-end reports say where its work is. A folder that is not in a git repository, a remote workspace, or a sandbox is refused (400). A start that fails before its session is made removes the worktree; once the session is made, the worktree is its own, and a repeat of the start delivers the first message again. Since 0.36.0, `worktree: true` also respects the owner's **Allow new worktrees** setting (403 when off), drive-aware placement, and space checks (409 on low space). While **Clean up finished workers' worktrees** is on, an `accept` or an `archive` by the lead releases the worktree: see [Release of a worktree](#release-of-a-worktree). The branch and frozen read-only transcript stay, an accepted worker is archived, and resumed execution (`send`, `submit`, shell) in a released worker is refused (`409`) so continuation starts a new session or worker instead of falling back to a shared folder.

- `cwd` selects an existing working folder using the same path rules as the folder picker (including `~`). Prefer an absolute path. A blank `cwd` counts as no `cwd`. A relative `cwd` resolves against the folder of the server process, not the folder of the source. The child loads that folder's project context and tools; the source stays in its own folder. A missing path or a file is rejected before a session is created. Since 0.19.0: an older Pi Pocket ignores `cwd` and uses the source's folder, so a gallery entry that needs it sets `minPocket` to `0.19.0`.
- `computer` selects a computer by name or id. Without it, the start stays on the source's computer, even when the source is on a runner. A named computer requires **Start subagents and linked teammates on other computers** to be on in the source and the person to have access to the computer and folder. An offline destination on another computer is refused; there is no fallback. Without `cwd`, the child uses the source's folder on the same computer or the new-session default on another. An optional `signal` ends the wait for folder approval. A stop during extra path checks also prevents the start. See [Work on other computers](../runners.md#work-on-other-computers).
- Without `title`, the title is the first line of the message.
- `model` is `provider/modelId`. While the owner's list (Menu → Providers → Subagent models) is empty, it must be the source's model. Once the list has models, it must be one of them, and the source's own model counts only when it is listed. Without `model`, the session uses the source's model if the list is empty or has it. If the list does not have it, the call is refused with an error that names the allowed models: the caller must choose one (the error is a 400 for a human route).
- `send` refuses a session that runs on a model off the list (a person changed it, or the owner changed the list), when the list is not empty. A message from a linked session to the session that started it is a reply, not work: it goes whatever model that session runs on.
- `thinking` can be any level, also one above the source's. Without it, the session uses the source's level. Pi Pocket lowers it to the highest level that the model has, or uses the lowest level of the model when it has none that low.
- When a model cannot be used now, Pi Pocket refuses the call before it makes anything.
- `report` selects automatic end-of-run reports: `"all"` (the default) or `"none"`. With `"none"`, no done, failed, or aborted run sends a report or a fallback notice to the source. The setting stays with the linked session across server restarts and applies to later runs too. A repeated start keeps the first call's setting. The session stays visible and can be opened as before; explicit `send` messages still work. Since 0.29.0: older versions ignore this option, so an extension that needs suppression must check `host.pocketVersion` and set gallery `minPocket` to `0.29.0`.

### Extra folders and files

Check `host.linkedSessions.extraFoldersVersion === 1` before supplying `extraFolders` and `host.linkedSessions.extraFilesVersion === 1` before supplying `extraFiles`. An older server can ignore an option it does not know.

The module must [declare `@pocketExtraPaths`](modules.md#declare-extra-paths). Only the owner sees **May give extra folders and files to sessions it starts** under that module in **Extensions → Installed**. The switch is off by default. A new start with either option requires an enabled, loaded version that declares the tag and has the switch on. Turning the switch off or loading a version without the tag blocks new grants. Grants already saved on sessions stay as they are.

When updating, install the declaring drop-in first, under the same file name. A server that already supports these options but does not check the tag keeps using its saved switch as before. Then update Pi Pocket and restart it. The new server uses the same saved switch for the declaring module; there is no need to turn it on again. If the server restarts before the drop-in is updated, the saved switch stays in place but cannot authorize new grants until the declaring version loads.

Each list accepts up to 16 entries of the form `{ path: string, access: "read" | "read-write" }`. Each path must be absolute and exist on the child's computer when the extension calls `start`. Pi Pocket saves the real path, after following links, and refuses paths in its data folder.

- `extraFolders` names directories where the same person could start a session. The session's settings show the folder grants and let an authorized person remove them.
- `extraFiles` names regular files. The same person must be able to start a session in each file's real parent folder. The grant includes only the file, not the parent or its other files. The runner checks each request against that exact path and access mode.

Extra folders and files do not need separate approvals. The approval for the new session covers them. Linked sessions do not inherit extra paths from their source. Replaying a start preserves the original grants, not the paths on the repeated request. A runner that does not support a requested grant must be updated before the start can succeed. For sessions on **This server**, grants are saved but do not change what the session can reach.

Set these grants in the extension's own code or owner settings, not from a model tool argument or a chat message. These options belong to `host.linkedSessions.start`, not the human-bound route or any other session start API. See [the runner's file check](../runners.md#what-a-session-can-reach-on-the-computer) for how the runner checks file requests.

## Starts from a human page

Since 0.16.0, a [conversation-bound route](routes.md#bind-a-source-conversation) gets `request.linkedSessions.start({ title?, message, model?, thinking?, cwd?, report? }, key)` and `list()`. These methods act as the authenticated person and bound source, not `host.requesterOf(source)`. They have no source-id or actor parameter. They end with the request, so await each start in the handler.

- The same team, source plan, turn, spend, allowed-model, and provider checks apply. No message is added to the source, and its requester is unchanged.
- Explicit thinking must be a level that the chosen model has. It is rejected rather than silently lowered. Omitted thinking inherits the source's level, which Pi Pocket lowers to a level that the model has. Read `request.conversation.model` and `thinkingLevel`, with `host.modelInfo("provider/modelId")`, to show the effective choices.
- Source folder/model/thinking changes while a start waits cause a 409. Other inherited agent settings are read fresh in the creation transaction. The target cannot be reconfigured to substitute another model, level, or folder before its first message is admitted.
- Keys share the existing receipt store. Prefix them with the module's name and keep one stable key per logical role start. A receipt made for another clicking person is a 409, never permission to act as that person.
- `list()` returns `HumanLinkedSession[]`: the existing address and audience-safe metadata, plus a `conversationId` visible to this person. Use `pocket.openConversation(item.conversationId)` or a start's `session` to open it. Do not put these ids in a model transcript. The host's `list(source)` still gives opaque addresses only.
- The route waits only for initial-message admission, not an answer. The final authorization boundary is when that admission enters Durable's mutation line. A short child-context lease rejects intervening source/target policy changes and rechecks synchronous actor, model, and spend policy there. After admission, later cancellation does not undo work.

Check for `web.conversationRoute` at runtime and set gallery `minPocket: "0.16.0"`. `host.linkedSessions` retains its previous requester behavior.

## Send a message

`send(source, { to, message, steer? }, key)` sends `message` to the linked session at the address `to`.

- Since 0.28.0 the message lands at the session's next pause, after its current tool round, as `steer: true` did before. With `steer: false` it waits for the session's run to end. Before 0.28.0 the default was to wait.
- `send` returns when the session takes the message, not when it answers.
- It returns `{ answers }` (since 0.28.0; before, nothing): whether the target's final answer comes back to the source by itself, which it does only when the source started the target and left automatic reports on (see below). With `report: "none"`, `answers` is false.
- Since 0.33.0 it also returns `busy`, whether the target was at work, and `queued`, how many messages wait in its queue before this one. A message to an idle session starts its run.
- The session that gets the message reads it in a fence. Words before it say that another session's agent wrote it, that it is a request and not an order from a person, and which address to write to. With automatic reports on, a message from the lead asks for one short update if a blocker, handoff, or changed expectation affects the lead’s next decision. It discourages routine progress and acknowledgments: the final answer goes back by itself. If the lead started the session with `report: "none"`, they instead say reports are off and to follow the message's return instructions, without asking for a second return channel. In all other cases when the final answer will not go back automatically, the message asks the recipient to send the answer once if requested.
- Every message that waits in a session's queue goes in together at its next pause (Pi Pocket sets Pi's `steeringMode` and `followUpMode` to `all` unless the owner set them in Pi's settings): a queue of agents' messages costs one turn, not one each.

## A session's final answer comes back by itself

Since 0.28.0, when a linked session's run ends, Pi Pocket sends the session that started it one message from the linked session's address: its final answer, up to 6,000 characters (more says how much is in the session), or why it failed, or that it was stopped. Since 0.33.0 a stop says who or what stopped it: a person (the lead must not send the work again unless the person asks), an Interrupt (it works on the new message now), a spend limit (tell the person), or the stall watch. The lead's own `stop` sends no report. It lands at the lead's next pause, once for each run, through the same path as `send`, with the lead's checks. A lead in plan mode takes it: a report is information. Since 0.33.0 a worker in plan mode reports too, and a report that the lead cannot take now (a spend limit, someone else's turn) waits: the lead gets one notice, and the report goes when a spend limit changes, or on a try every 30 seconds. After a restart, Pi Pocket sends the reports of the recent runs whose lead does not have them, so a crash at the end of a run, or a restart while reports wait, loses nothing. An archived lead gets nothing.

Since 0.37.0, a linked session is finished only when nothing that it started runs:

- While a background job or a subagent of it runs, its report waits. The lead's work bar shows it as still running, and the lead's `list` also names what runs.
- When it works no more and has no job, Pi Pocket ends all else that the commands in the session left running (`&`, `nohup`, a browser whose script is gone), with what those started, before the report. A program counts when it is in the process group of a command of the session, has the session's scratch folder in its environment, or, on Windows, was started by a command. A program with no parent also counts when its command line has a path in that folder and it started during a command (macOS and Windows). That includes what a person started there with `!`. Any other program stays. While one does not end, or the system does not say what runs, the worker still runs, and Pi Pocket tries again.

So a tool that starts linked sessions need not ask them to report, and need not poll: the lead ends its turn, and the answers wake it. The report's fence shows as a linked session's card, like a message. Only the session that started one hears its end of run: a linked session that asks its lead, or a sibling, gets an answer only when that session sends one, and the message tells it to.

A lead can turn this off with `host.linkedSessions.reports(lead, { take: false }, key)`. Then no run end of a session it started reaches it: old ones, archived ones, from any start path. A message from it then asks the target to send the answer, and `send` returns `answers: false`. `take: true` turns the answers back on. An older Pi Pocket has no `reports`: check for it.

An orchestration extension with its own return channel can opt out for each session it starts:

```ts
const { session, address } = await host.linkedSessions.start(
    source,
    { message: "Do the task; return the result through the extension's channel.", report: "none" },
    key,
);
```

With `report: "none"`, the extension must deliver results, failures, and stops through its own channel when needed. Pi Pocket does not wake the lead for those runs. This only turns off automatic reports, not explicit messages between sessions or access to the session. Agent Teams and extensions that omit `report` keep reporting every run.

## Stop a run

`stop(source, { to, reason?, keepJobs? }, key)` stops the run of the linked session at the address `to`.

- Only the current lead may stop it (403 for the session itself or a sibling). Since 0.33.0 this was the session that started it; a move changes the lead. Stopping is the safe direction: it needs the person Pi works for to see and steer both sessions, but not the turn, plan mode off, or room under a spend limit.
- The messages that agents queued there are withdrawn. A person's own queued messages are held, as a person's Stop holds them: a person sends or drops them.
- Its running background jobs stop too, unless `keepJobs` is true.
- `reason` is a few words, kept with the stop.
- No report of this run's end goes to the lead: the result says it all.
- When the session is idle, it has no run to stop: the call only withdraws what waits in its queue and stops its jobs.
- It returns `{ busy, withdrawn, jobs }`: whether the session was working, how many agents' messages it withdrew, and the jobs it stopped (`id`, `command`).
- Since 0.28.0. An older Pi Pocket has no `stop`, so a module checks for it and sets `minPocket` to `0.28.0` when it needs it. Before 0.33.0 any member of the team could stop another, the stop needed the turn and room under the spend limit, and it held agents' queued messages too.

## A session's step

`step(source, { text, eta? })` (since 0.33.0) stores the step that `source` says it is at, on its own session entry: `step: { text, at, eta? }`. `text` is one line, cut to 80 characters. `eta` is the minutes left (0 to 1440; anything else is refused with a 400), stored as a time. It is no message: it wakes no session. The session list carries it, so a browser shows it; a step older than the session's run start is stale. Agent Teams calls it for `team step`.

## The same-file note

`changed(source, path)` (since 0.33.0) records that `source` changed the file at `path` with `edit` or `write`. It returns the other member of its team that changed the same file in the last hour, as `{ address, title?, at }`, once for each file and pair, and only one in the family that the person Pi works for sees. The title comes only when everyone who sees the source sees that session too. A file in a git repository counts by its repository and its path from the top folder, so two worktrees of one repository match and two repositories do not; a file outside any counts by its real path. Agent Teams calls it after each `edit` and `write`, and adds one line to the tool's result. It is kept in memory: a restart forgets older changes, and changes made with `bash` are not seen.

## Archive a session

`archive(source, { to, archived? }, key)` archives the linked session at the address `to`. With `archived: false`, it brings the session back. Without `archived`, it archives.

- It returns `{ archived, repeating, delayHours? }`. `archived` says whether the session is archived now. `repeating` is how many of its repeating schedules keep running: an archive does not stop them.
- Since 0.37.0 it also releases the worktree of the worker, as `accept` does, when Pi works for the owner. `delayHours` then says after how many hours it goes. An archive with `archived: false` takes that release back, but not one from `accept`. A release that waits already keeps its time.
- It needs the same access as `send`, and only the current lead may archive it.
- Since 0.28.0.

## Stop a session for good

`quiesce(source, { to, archive?, timeoutMs? }, key)` (since next, experimental) stops a linked session for good, and proves it. A plain `stop` and `archive` leave its schedules, and they do not report what still runs. Use `quiesce` to clean up a helper:

1. Call `quiesce`. It fences the session first: from that commit on, nothing new starts there from any path, until `lift`. Then it cancels its schedules, drops its queued and held messages, and stops its run and its background commands, here or on its computer. It archives the session too, unless `archive: false`.
2. If `quiet` is true, nothing runs or waits there now: release what the helper used.
3. If not, keep it. Show `unconfirmed` or `stopOwed`, and call `quiescence(source, { to })` again later. Never release on a timeout or an error.

When its computer is offline, the stop is kept, also across a server restart, and lands when the computer is back. Until then `stopOwed` is true and `quiet` is false. `lift(source, { to }, key)` lifts the fence; bringing the session back from the archive does not. See [`linkedSessions.quiesce`](reference/host.md#linkedsessionsquiesce).

A start can give the session its role in the same commit that makes it: `assignment` in `start`, read with `assignment(conversation)`. After a lost reply or a reload, `find(source, key)` gives back the session that a start key made.

## Accept a finished worktree worker

`accept(source, { to }, key)` explicitly accepts an eligible direct worktree worker's result. Since 0.37.0 the rest is automatic: when the timer ends, its folders go, and it is archived.

- Only its current lead may call it, with owner authority and the same access as `archive`.
- It refuses a session with no worktree of its own, one that Pi works in now, and a worktree that Pi Pocket did not make. Since 0.37.0 it also refuses one while something that it started still runs, and names it.
- When **Clean up finished workers' worktrees** is on, it returns `{ accepted: true, scheduled: true, delayHours }`. When it is off, it returns `{ accepted: false, scheduled: false }`, and the worktree stays.
- Once released after acceptance, the direct lead can page bounded visible text history (`team read` with `history: true`) through the durable accepted entry ceiling without waking the worker, enforcing current reset, edit, hidden-value, audience, and recipient-provider controls (siblings, legacy/archive-only releases, and active or idle workers are refused).
- Since 0.36.0.

## Release of a worktree

Since 0.37.0, `accept` and `archive` by the lead start the same timer (Menu → App settings → **Worktrees** → **Delete them**: at once, 2 hours, 1 day, or 1 week; 2 hours by default). When it ends, only the stored session stays, in the archive. It still opens and reads as before.

- The complete worktree folder goes, and Git's own record of it. Files that Git ignores and `.env` files are deleted with the folder, and there is no copy of them.
- The branch goes only when a local branch that Pi Pocket did not make has all of its commits (you merged it, or it has none of its own), and nothing was saved for it. Each hour Pi Pocket looks again.
- **In all other cases the branch stays**, with uncommitted work on it: also after a squash merge, when only a remote has the commits, or when only another `pocket/` branch has them. **Clean up archived sessions** → **Worktree inventory** shows it with **Delete**, and the lead gets a note.
- The branch also stays, and the list says why, when the source folder leads to another repository now. **Delete** needs the same proof of the repository: without it, it deletes nothing and says why.
- The output of the background jobs that the worker ran goes too. Its uploads stay, as part of the session.
- A remote branch is never deleted, and neither is a branch that Pi Pocket did not make or one that is checked out.
- When **Clean up finished workers' worktrees** is off, nothing is deleted, also not what waited already.
- New work for the worker (a message, a schedule, a session that it starts) cancels the release. So does a restore, after an archive.
- A worktree in use when the timer ends stays until that ends, and then goes with no new order. In use means: Pi, a command, or a background job works there; the worker waits for a person, or has queued, held, or scheduled messages.
- Another open session in the folder, such as a reviewer, keeps the worktree until it leaves, is archived, or is accepted, also while it is idle. The reason names it. A job or a subagent of an archived session there keeps it too.
- Changed and untracked files go in one commit on top of the worktree's HEAD, under `refs/pocket/saved/`. Once the folder is gone, the branch moves to that commit; the ref stays until you delete the branch. Commits of a detached HEAD, and work that a stopped rebase or merge put aside (`--autostash`), are saved too. Work that does not fit on top of the branch stays in its own ref, and the list names it. The commit holds each file as it is on the disk, also what a git filter would take out of it: text that a filter removes, such as a password, can then be on this local branch. When the index has something else, `<branch>^2` holds what was staged.
- An env file that nobody committed is never on the branch, and the list says so. These names count: `.env`, `.envrc`, and `.env.local`, `.env.development`, `.env.production`, `.env.test`, and `.env.staging`, each also with `.local` at the end, `prod.env`, and `.plane.env`. A file with any other name, such as `.env.example` or `dev.env`, is saved as normal content, and so is one that a commit has already.
- A large file is saved as any other, with no size limit, so the repository grows by its compressed size. The save may take 10 minutes. When it takes longer, or the disk is full, or a file or folder cannot be read (an ignored folder too), the worktree stays, and Pi Pocket tries again every 10 minutes.
- A repository inside the worktree (a submodule, a clone, or a bare one) goes with the folder, also with work that is on no remote: git saves only its commit id. Another Git worktree inside the folder goes with it too: its branch and commits stay in their repository, and its uncommitted work is saved on its branch first. The same goes for one in the scratch folder. **Remove worktree** without force keeps the scratch folder while a repository in it has work that is on no remote.
- After the save, Pi Pocket compares the list of files (size and time) and git's state with those from before it, and removes the folder only when nothing changed. After a stop in the middle, it does all checks and the save again.
- The worktree also stays when it is locked with `git worktree lock`, or when its folder cannot be verified (a drive that is not connected). `list` gives the reason in `stays`, the Worktree inventory shows it, and the lead gets a note for a reason that does not end by itself.
- The timer survives a restart. A release whose time ended while the server was off goes on after the start.
- Workers that a lead accepted or archived before the update to 0.37.0, and whose worktree is still there, stay until the owner taps **OK** in a bar, once for all of them. So do releases that the earlier version left open, and the branches of workers that it released. A new accept or archive of such a worker, with no new work, does not replace the OK. With no OK they stay, also after restarts and updates. Closing the bar is no OK: each start of the server shows it again while any wait. Workers accepted after the update need no OK.
- The timer of the old ones starts at the OK, and a restart does not start it again. The bar then has the time, the numbers, what is deleted, and a button to the setting. It stays, also after a reload and with the session-cleanup module off, until the owner taps **Show list**, closes it, or the time of the last one ends. **Clean up archived sessions** → **Worktree inventory** → **Scan worktrees** shows for each one that it goes, or why it stays. A worktree that something holds at the OK comes into the bar once it is free, and its complete time starts then. A branch that Pi Pocket cannot be sure of stays in the list.
- Old workers that a 0.37.0 beta took over keep the time that it gave them, with no question. Copies of env files that a beta made are deleted at the first start.
- The lead's call records (the newest 1000) say which they are. A worker that got a message, ran, or was restored after that accept or archive stays, and so does one that only a person archived: archive it again to release it.

## List the sessions

`list(source)` gives the sessions linked to the source, at any distance, that the person whom Pi works for can see.

- Each one has an `address` of the source's own, so no session's id goes into the source's transcript.
- A session on another computer has a `computer` name only when everyone who sees the source can see that session and is allowed to know the computer's name. Same-computer sessions omit it.
- Each one has its title, folder, and state only when all the people who see the source also see it. Since 0.28.0 that state includes `failed`: why its last run gave up, the same short line the session list shows, and only while that failure stands. A later run clears it. A run that was stopped is not a failure.
- Since 0.33.0 the state also has `stopped` (who or what stopped its last run, and when, while it is idle after it), `waiting` (it waits for a person), `queued` (messages in its queue), `jobs` (background jobs that run there), `left` (since 0.37.0, for its lead: the commands of what still runs there), and, while it works, `since` (when its run started) and `doing` (what it waits on now, such as "its bash call").
- Since 0.36.0 worktree workers also include `worktree: { branch, state, stays?, saved?, history? }` (`active`, `accepted`, `releasing`, or `released`, with `history: true` only for an authorized direct lead of a released lead-accepted worker) under the same audience check, so leads can tell released read-only workers apart from active ones. Since 0.37.0, `accepted` also means archived by the lead, `stays` says why such a worktree is still there after its time, and `saved` names the branch that stays, and each ref with work that is not on it (before the folder is gone: only the refs).

Addresses belong to the session that has them. A normal fork starts with none and does not join the team. With Undo, the team and the original’s addresses move to the replacement. As usual, Pi must work for someone in the session before the host calls can act.

## Read the quota of a start

`quota(source, { model })` tells how much quota the model of a new linked session has left. It reads the model that `start` would use with the same `model` (left out: the source's model, as `start` picks it). It does not start a session or send a model request, and it asks nobody.

- The numbers come from the limit headers of the model's last response, the same headers that Usage left shows. Only a response that took the same route counts: the same base URL and API format, and exactly the same credentials (the API key in the adapter's own header, and every configured key in its own header), or the same sign-in of a subscription. A request that shared only one of its keys, or carried them in other headers, took another route. Usage left shows one row for each provider. This read is for one exact model.
- `windows` gives each limit with `usedPercent` (0 to 100), `resetAt`, and `state` (`ok`, `low`, or `limited`). A window whose reset time passed is left out. `observedAt` is when the response came, and `source` is `"response"`. `checkedAt` is when the read was made.
- When no numbers for the route are known, `windows` is empty and `unknown` says why: `no-observation` (no response of the model since the server started, or since a sign-in or sign-out), `not-reported` (its last response had no limit headers, or none for this model), `other-credential` (its last response took another base URL or credential), `reset-passed`, or `not-observable` (Pi Pocket cannot hear this model's responses).
- `held` says that the limit gate holds the model's requests, and why. `held.until` is when the gate lets the next request try. It is not the provider's reset time, and the limit can still be there then.
- The result has no key, token, header, or URL. Pi Pocket keeps a credential only as an HMAC with a key that it makes at each server start, and only in memory. After a restart, the numbers are unknown until the next response.
- It needs the checks of `start` that say who may start a session: someone Pi works for in the source, who can steer it, start sessions on its computer, and has the turn; a source that is not a linked session; and a model that `start` allows and can use now. A session whose approval ended is refused. Plan mode and the spend limit do not refuse a read.
- Since next. An older Pi Pocket has no `quota`: check for it.

## Move a worker to another session

A plain archive does not move the workers. The owner can use `host.linkedSessions.adopt(to, { from, workers }, key)` to move a batch from an archived lead to an active lead. Both leads must be sessions the owner started. Pi must work for the owner in `to`, and the owner must be able to steer each worker and both leads.

Give each worker as `{ address }` or `{ session }`, with its conversation id as `session`. Each worker must be directly linked to `from` and have a saved address there. Pi Pocket moves the whole batch in one save or moves nothing. It returns an array of `{ session, address }` in request order. An empty batch returns an empty array. The single-worker forms `{ from, address }` and `{ from, session }` use the same move and return one item instead of an array.

A retry with the same key and workers returns the saved result, even if the owner unarchived the old lead. A different list or order with that key is refused (409). Recovery can call `adopt(to, { from, replayOnly: true }, key)` to read the saved array without a move or an archive check. It returns `null` if the key has no receipt. You can also add `replayOnly: true` to a batch or single-worker request to keep its result shape. Only the owner can read the receipt. Check that `adopt` is present before calling it.

A move gives no person access, and the worker keeps its folder, work, and own report setting. Every person who can see the new lead must also be able to see the worker before adoption. The old lead can no longer direct it. The new lead can list, send to, stop, or archive the worker with the usual checks. Run-end reports go to the current lead, not to the archived one. A worker can list its new lead for explicit replies; an address for the old lead does not point to the new one.

## Who it acts for

`start`, `send`, `stop`, and `archive` act for the person whom Pi works for in the source. They need that person's access and right to steer. To start a session, that person must also have access to all sessions. `stop` and `archive` reach only a session that the source leads and that the person can see.

Pi Pocket refuses `start`, `send`, `archive`, and `adopt` while the source is in plan mode, past a spend limit, or while another person has the turn. `send` also needs the turn, and room under the spend limit, in the target session. `stop` needs none of these.

## Limits of a team

Pi Pocket keeps a team small. Past these limits ([Limits](reference/limits.md#linked-sessions)), it refuses the call with a plain error:

- A linked session can send messages to the other sessions of its team. It cannot start sessions.
- Since 0.19.0, no count limits the sessions that a session starts. Before 0.19.0, a session started a limited number.
- Since 0.19.0, no count of messages between the sessions of a team stops them, and since 0.28.0 none counts them. Before 0.19.0, they stopped after a limited number until a person wrote in one of them.
- The budget of the session that started a team covers all of the team. What its linked sessions spend counts against it.
- A message and a title have a length limit. A title is one line, without invisible or direction characters.

**Note:** since 0.19.0, no count limit applies to a team. The spend limit of the top session is the brake. The owner can set a session budget for a team in Menu → Spend.

## Replays

Give a `key` that stays the same when the call runs again: `${api.taskId}:${api.callId}`. A call with a key that Pi Pocket saw before returns what the first call returned, and does not act again. So a replay makes one session, sends one message, stops one run, and archives once. A repeated `stop` returns the first call's `{ busy }`. A repeated `archive` returns the first call's `{ archived, repeating }`, not a state someone changed later. Pi Pocket keeps the record of a key for a limited time, and for a limited number of calls ([limits](reference/limits.md#linked-sessions)).

The errors say what is wrong. They do not tell Pi what to do about it: your tool tells Pi that.
