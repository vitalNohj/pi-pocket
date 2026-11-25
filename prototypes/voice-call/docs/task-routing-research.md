# Task routing for voice calls

## Summary

- Keep the fast talker and slow coding session separate. Measure useful speech and finished work separately.
- Keep related turns on the same work item and branch. Do not send them to whichever session looks free.
- Worktrees prevent checkout collisions. They do not prevent conflicting patches or incompatible behavior after a clean merge.
- Prefer explicit intent and cheap rules for clear routes. Use the talker or ask one question when the target is ambiguous.
- Keep 3 side sessions as a baseline, not a target. Test a shared queue and several limits on active work.
- Use a planner for work with clear independent parts. Keep coupled or small changes with one writer.
- First tests: affinity and router comparison, a merge-and-test gate, and a concurrency sweep. Judge all 3 by verified outcomes, not acknowledgments.

## Review of the current design

Checked on 2026-11-25 at `44725431` on `feat/voice-calls`. This is a code read, not a measurement of a live call.

### What the code actually does

- **Talker.** [`src/prefs.js`](../src/prefs.js) defaults to Haiku 5.5 through `codex-lb` with reasoning effort `none`. Its comment reports 0.8 s to first word versus 1.8 s at default effort. That is not a call-wide latency result. [`SYSTEM_LINKED`](../src/app.js#L38) bars the talker from implementing work. `do_task` is its only implementation dispatch tool, not its only work-related tool. It can read and search to answer simple questions itself. `ask` starts a side helper for deeper work, code, or web questions. There are also status, changes, note, stop, show, and hang-up tools.
- **Default routing.** The [`tool` route and `do_task`](../ext/voice-call-proto.ts#L683) prefer an idle main session. If main is busy and `part_of_current_work` is true, the route returns `steer`. Otherwise it requests a new side task below `FORK_CAP = 3`. At the cap, [`toLeastBusy()`](../ext/voice-call-proto.ts#L625) scores `given * 2 + Number(running)` and takes the lowest. It sends `followUp`: immediately if idle, after current work if busy. `given` counts assignments since the last `run.ended` reset. It is not a measured queue length or remaining runtime. Below the cap this path can create a new fork even when a side task sits idle. The placement rules are fixed, but the talker supplies the intent bit. This is not an LLM-free router.
- **Talker picks.** [`ROUTING_RULES`](../src/app.js#L76), `TALKER_TOOLS_PICK`, and [`picked()`](../ext/voice-call-proto.ts#L653) allow `main_now`, `main_next`, `new_side_task`, and `side:<id>`. An explicit busy side target is steered at its next step, not queued. `main_next` queues behind main. An unknown side ID is not sent. Other unrecognized destinations fall through like `new_side_task`. A new side task at the cap silently becomes a least-busy assignment at the routing layer. [`workList()`](../ext/voice-call-proto.ts#L642) shows main's busy time and last step, and each side task's busy flag, clipped last assignment, and approximate queued count. The talker does not see the cap. The server adds the list to the latest user turn and the client preserves that snapshot in history.
- **Pool and starting state.** The cap counts tracked side-task sessions per main session, not concurrent runs across the server. Main is additional. `ask` helpers do not count toward the cap. Task forks stay open, with their branch and history, until they leave tracking, for example on archive, removal, or stop. [`startFork()`](../src/forks.js#L52) defaults to full history. Summary mode forks then requests compaction before submitting. Fresh mode starts a linked session with only the brief and an optional model choice. A Git write task normally gets a worktree. Full and summary use the core fork route, which [copies tracked uncommitted changes and some new files](../../../src/server/worktrees.ts#L125). Fresh makes a worktree from committed `HEAD`. Full and summary fall back to the same folder on a no-repository error. The fresh route falls back if its worktree setup fails. Questions use plan mode, not a writer worktree. Fresh question startup is read-only by prompt first; the client enables plan mode after the startup response.
- **Who dispatches and speaks.** [`runTool()`](../src/app.js#L629) gets a routing decision, then the tab submits or creates the session with the person's sign-in. Most tools wait for the talker's reply to finish playing. Read-only look tools can start earlier. [`afterTools()`](../src/app.js#L670) records tool outcomes and may speak them, but does not always say the chosen destination after a neutral acknowledgment. [`onAgent()` and `maybeRelay()`](../src/app.js#L490) queue updates for a quiet moment or the next user turn. The main session streams steps, approval waits, and answers through `thinker` events. For side tasks and questions, the ordinary relay is a clipped final answer, not a live project-wide progress stream. [`forkAnswer()`](../ext/voice-call-proto.ts#L882) forwards it to the call, not to main as a work report. The prompt asks the worker to commit and leave the merge to the user or main. No code verifies a commit or merge readiness before the answer is relayed.
- **Interruption.** [`interrupt()`](../src/app.js#L869) stops speech and talker generation. It can drop tool calls not yet dispatched. It does not cancel work already sent to a coding session. `stop` is a separate confirmed action. Keep that distinction.

### What to keep, and what is missing

Keep the short voice path, late commitment of work after a settled turn, isolated branches where possible, and explicit human control of merges. These fit the documented voice and coding patterns [V1, V5, V9, S5, S22]. Reusing a session can save context and setup when the work is related. Full history is a useful comparison, not a guarantee of cache hits or lower cost.

The pool uses the **session** as both the capacity slot and the unit of work. Those should be separate. A finished feature should retain its branch, without reserving an active slot. An unrelated job should not inherit that branch or its conversation. Today a queued assignment can overwrite the label used for an older job's answer. There is no stable task ID, goal, base revision, dependency list, or per-task completion record in `forks`. The latest task text is not enough for reliable follow-ups. The main session also has no stable work title in `[work]`.

Placement and dispatch are separate calls. A new fork is counted only when tracked or started. Two calls can decide that the same space is free. A failed submit can also leave `given` ahead of reality. The maps are in memory. The cap is a routing policy, not an atomic admission limit or a recovery plan. The non-Git fallback can allow parallel writes to the same directory. Do not treat it as isolated.

There is no dependency check, overlap check, merge queue, or combined test gate. A successful side run can still depend on a stale base. A full-history fork can also commit copied main-session changes unintentionally. Return a commit range and verification status, not only a claim that a branch is ready. Measure the voice and integration gaps before adding a larger planner.

## Alternatives and tests

These are proposed experiments, not features built here. Section 5 gives the common harness. Set thresholds before the runs. Safety checks apply even if a variant is faster.

### 1. Keep one branch per related work item

- **What and why.** Pin follow-ups to a stable task ID, not a slot. Store the goal, aliases, branch, base, and status. Steer explicit corrections. Queue additive work when it should follow the current run. Reopen a finished item if it still has the right base. Do not attach distinct work just because it touches a nearby file. Conductor groups by what should ship together. Co-Coder shows why keeping coupled work together can pay [S22, P14].
- **Where.** Replace the single `fork.task` string in `ext/voice-call-proto.ts` with task records. Add IDs and goals to `workList()`. Resolve affinity before `picked()` or `toLeastBusy()` runs. Pass the ID through `src/app.js` `runTool()` and `forkAnswer()`.
- **Test.** Replay references such as “also add a test for that” after intervening work, while main is idle, and after the side task finishes. Include similar but unrelated jobs. Compare both current modes with affinity. Pass at ≥95% correct branch on labeled follow-ups and at least half as many wrong-branch edits, with no lost tasks or extra context carried into unrelated jobs.

### 2. Compare an LLM-free router with the talker's pick

- **What and why.** Use selected task ID, explicit branch or issue name, exact symbol or path, and simple recency rules. Ask one question below a confidence threshold. Then test a hybrid that calls on the talker's judgment only for ambiguous cases. The talker may still detect that work was requested. The deterministic placement arm must not use `where`, `part_of_current_work`, or the talker's paraphrase as routing evidence. Jarvis separates intent judgments from state checks. RouteLLM motivates evaluating a cheap routing layer, but routes to models, not work branches [V13, P22].
- **Where.** Add `routeTask()` behind `do_task` in `ext/voice-call-proto.ts`. Give it the finalized transcript and any UI target separately from the task brief. Keep current `picked()` as a control. Validate the allowed action and live target server-side in every arm.
- **Test.** Blind-label intended target and action: steer, append, new, or ask. Run exact references, vague language, garbled transcripts, false affinities, and stale IDs. Keep speech and work models fixed. Pass if the rules or hybrid are within 2 percentage points of the better current mode in correct actions, cut expensive misroutes, and do not add more than 100 ms to p95 useful acknowledgment. Count clarification turns and added model tokens. Do not count an unnecessary question as a correct route.

### 3. Use one queue of ready jobs instead of pre-assigning overflow

- **What and why.** Claim eligible work when a worker slot frees up. Keep a separate home for each work item and its branch. A job can wait for dependencies or a needed workspace, but not just because an early estimate pinned it to a slow session. Start with FIFO plus aging. Then compare estimated finish time using observed runtime, setup, and cache or branch reuse. Claude teams claim unblocked tasks. SwarmX shows the value of measuring tail latency and resource demand, at a different layer [S3, P23].
- **Where.** Move the `toLeastBusy()` overflow decision to a dispatcher in `ext/voice-call-proto.ts`. Make claims atomic and idempotent. Reserve capacity before creating a fork. Release on actual outcome. Reconcile on restart. Keep explicit steering outside the ready queue.
- **Test.** Replay bursts with one long job, several short jobs, a blocked job, and failed startup. Use a fake clock and worker durations from traces. Compare current least count, central FIFO, and finish-time scoring under the same cap. Pass at ≥20% lower p95 queue wait on mixed bursts, no duplicates or starvation, and no penalty over 5% in p95 time to verified result for quiet traffic.

### 4. Tune active writers, not saved sessions

- **What and why.** Sweep 0, 1, 2, 3, 4, and 6 side-writer slots, with main measured separately. Zero is a serial control. Keep read-only helpers under a separate budget. Compare fixed caps with admission bounded by ready independent work, total budget, and provider headroom. Claude's 3–5 teammates is a starting suggestion, not a controlled optimum. A controlled concurrency study often found slower runs [S3, P15].
- **Where.** Replace `FORK_CAP` in the experiment with an active-run limit and a separate retention limit for `sideTasks()`. Log active writers, helpers, rate limits, tokens, setup time, and integration time. Enforce a per-repo write admission check.
- **Test.** Sweep on recorded bursts and task-duration replays first. Confirm the finalists with real agents within the test host's worker budget. Validate any higher cap only on capacity set aside for that test. Compare independent, coupled, and mixed bursts. Select the smallest cap within 5% of the best verified changes per hour that stays within 2 points of serial quality and 10% of the best qualifying p95 verified latency. Report cost per verified change and p95 voice latency. If nothing beats 3 within the budget, keep 3.

### 5. Add a planner only for requests with independent pieces

- **What and why.** After the voice acknowledgment, let a planner propose a short dependency graph. Give each child a deliverable, write scope, base revision, dependencies, and checks. Run research, independent tests, or disjoint edits in parallel. Keep coupled edits with one owner. Give one integrator the final combined result. Compare an explicit “split this” control with an automatic gate. CAID and Co-Coder show gains with structured splits. The dynamic concurrency study shows why a planner should not fan out by default [P13–P15].
- **Where.** Add a planner action from `tool` → `do_task`. Reuse `startFork()` for scoped children after validation. Use the dispatcher for unblocked nodes and route outputs to one integration task. Never let the talker's fast prompt invent or execute a plan on its own.
- **Test.** Run single edits, independent module migrations, and interface-first changes with the same model and total budget. Compare one agent, a human-authored plan, and a generated plan. The human plan separates scheduling failures from planning failures. Pass if generated splits reduce median time to verified delivery ≥20% on independent jobs with ≤10% higher cost and no quality loss. The automatic gate must keep p95 for small or coupled jobs within 5% of no planner.

### 6. Prevent overlap where possible and verify the combined patch

- **What and why.** Give writers scopes at dispatch. Reserve shared paths or interface contracts. Serialize unknown or overlapping writes until a read-only scout can narrow the scope. Give non-Git directories one writer. Record actual changed files and base/head commits. Before saying “ready,” trial-merge against the current target and preceding accepted changes, in a disposable checkout. Test the combined result. A conflict or test failure goes to one integrator; the final merge still needs approval [S3, S26, S27, P16, P18].
- **Where.** Store scope and base with the job in `ext/voice-call-proto.ts`. Adjust `startFork()` and `fresh/:id` to select a known snapshot. Make `forkAnswer()` report committed, blocked, or verified as distinct states. Use `git merge-tree` for a dry textual check. Run tests on the staged combination, not just a diff or a single branch.
- **Test.** Try edits to the same line, disjoint edits in one file, a rename and caller in different files, stale base, and a dirty main checkout. Require zero checkout clobbers and zero false “ready” states in seeded conflict cases. Catch every seeded textual conflict and every seeded semantic failure with a test. Compare real merge rework and p95 verified latency. The gate should cut rework by at least half without adding more than 10% to median latency on conflict-free jobs.

### 7. Make asynchronous delivery task-aware

- **What and why.** Return an accepted job ID promptly after the turn is settled. Send milestones, blockers, and durable results with ID and version. Keep routine progress quiet while the user talks. Give stalled jobs an honest status. Do not speak a result for a superseded version. Stopping speech, replacing a task, and stopping a run are different actions [V5, V6, V9, V10, V13].
- **Where.** Add accepted/running/blocked/finished events to `tell()` and `forkAnswer()`. In `src/app.js` `runTool()`, `onAgent()`, `maybeRelay()`, and `interrupt()`, bind each output to its task and version. Keep an interrupted final pending until it is heard or dismissed. Preserve stop confirmation and approval on screen.
- **Test.** Replay a normal barge-in, an amendment mid-run, a late result, a repeat turn, reconnect, and stop. Inject delays at the tool and playback boundaries. Pass with no duplicate dispatches, stale spoken completions, or workers stopped by speech alone. Require p95 barge-in-to-silence ≤200 ms and p95 accept-to-status ≤1 s after the dispatcher confirms acceptance. Measure the real speech path separately from the stub.

### 8. Compare short handoffs with full history

- **What and why.** Add a fresh start with a versioned handoff: goal, decisions, open questions, relevant files, base, and acceptance checks. Compare it to full, compacted, and task-only starts. A lean handoff can lower repeated context cost, but it may omit an important decision. Claude Code subagents get focused context. Agentless localizes before fixing rather than giving every step all the context [S2, P6].
- **Where.** Add the handoff to `src/forks.js` `startFork()` and `BRIEF`. Log compaction time and cache usage. In the experiment, pin byte-identical snapshots and use the same model. Otherwise the fresh route's committed-only base confounds the comparison.
- **Test.** Use tasks with hidden prior constraints, unrelated work, and successive amendments. Cross warm and cold starts. Pass if the lean handoff stays within 2 points of full-history acceptance and reduces median cost per accepted task ≥20% or p95 time to first worker step ≥15%. Check missed requirements separately.

## Findings by question

### 1. How systems route and integrate work

Three patterns are distinct. **Independent jobs** start in isolated workspaces and return diffs or pull requests. The user often chooses the task boundaries. **Specialist roles** hand off planning, navigation, writing, or testing inside one job; these steps need not run concurrently. **Orchestrated scopes** use a lead to assign ready work and check combined results. Anthropic calls out a fourth distinction: fixed parallel steps for known work versus a model-driven orchestrator when the steps are not known in advance [S1].

| System | Scheduling, grouping, and integration |
| --- | --- |
| **Claude Code** | Subagents get focused context and return to the parent. Background execution and worktree isolation are options, not defaults for every agent. Agent teams are separate sessions with a lead, messages, and a shared list. Teammates claim unblocked items under a lock or get assignments. The docs advise distinct file ownership and review. The lead synthesizes; a claimed task does not make a merge safe [S2, S3]. |
| **OpenAI Codex** | Cloud tasks were designed to run one task per sandbox, with test and terminal evidence, commit, review, and PR handoff. The Codex worktree UI supports multiple independent chats and handoff to a local checkout. Separately, Codex multi-agent orchestration spawns and collects subagents in a chat. The docs favor read-heavy work first because write-heavy use needs coordination [S5–S7]. |
| **Cursor** | Cloud Agents, formerly Background Agents, run in isolated VMs and separate source branches. Users or integrations start and steer them. PRs and demo artifacts are returned for review. A separate engineering experiment abandoned a shared claim-file lock as a bottleneck. It used recursive planners, scoped workers, and a judge between cycles. The blog reports large projects, not a controlled estimate for a voice pool [S8, S9]. |
| **Devin** | A coordinator can group a request by package or repo, launch managed Devins in separate VMs, send follow-ups, resolve conflicts, and combine results. The user can also explicitly ask for one worker per module. The migration example starts with independent work packages, not interchangeable destinations [S10]. |
| **GitHub Copilot coding/cloud agent** | Users delegate issues or prompts. Cloud work is on one branch at a time and opens one PR per task. Review and CI live in the PR flow. Agent Merge can work on selected failing checks or merge conflicts. It is not evidence that tasks are grouped semantically across a conversation [S11]. |
| **Google Jules** | A task clones a chosen branch in a VM. Jules drafts a plan; the API can require plan approval. A session accepts messages and can publish a PR. That gives a follow-up target and a review unit. The cited docs do not specify automatic routing among open sessions [S12, S13]. |
| **OpenHands** | The SDK's task tool delegates to specialists and returns results synchronously to the parent. Independent tool calls can be parallel, a different scope. Agent Canvas documents separate triage, development, review, and watchdog automations with test and merge checks [S14–S16]. |
| **SWE-agent** | `run_batch.py` runs separate issue instances with a configurable worker count. It collects benchmark predictions, not a merged product patch. This is a useful throughput control for independent jobs [S17, P3]. |
| **Factory** | Missions use an approved plan, features, milestones, workers, and validation. Factory explicitly asks when parallel work is better than sequential work; the Mission docs do not establish an optimum. Droid CLI offers isolated worktree execution. Do not infer that each Mission worker automatically gets a distinct branch [S18, S19]. |
| **Sculptor / Imbue** | The current workspace uses a branch, worktree, and diff view per unit of work. Users start tickets and review and merge results. An earlier engineering note describes separate development containers and faster warm startup. A worktree alone does not isolate dependencies, ports, or other local resources [S20, S21]. |
| **Conductor** | Put everything that should be reviewed and merged together in one workspace. Split independent changes into separate branches and worktrees. Use the checks, diff, PR, and merge flow. Resolve conflicts and rerun checks. This is explicit human grouping [S22]. |
| **Container Use / Dagger** | An agent can request container environments backed by Git branches. Run different tasks independently, or try competing solutions and choose one. Inspect logs and diffs before merge. This is an environment primitive, not a task router [S23]. |
| **Vibe Kanban** | A workspace is the task unit. It can hold several repository states and conversations. Users inspect diffs, make PRs, merge, or rebase and resolve conflicts. More conversations do not imply more isolated copies of the same workspace [S24, S25]. |

Two first-party experiments show how much the task matters. Cursor reports hundreds of workers on one browser project, not a product default or a speed guarantee [S9]. Anthropic ran 16 agents on a C compiler. Agents claimed work with lock files and pulled and merged changes. Conflicts were frequent. At a shared kernel-build bottleneck, a reference compiler let workers isolate failures. The run used nearly 2,000 Claude Code sessions and about $20,000 in API cost. It built Linux 6.9 on three architectures, but had known compiler limitations [S4].

### 2. What the papers measure

**The numbers are not a leaderboard.** SWE-bench uses issue/patch pairs on pinned repositories. Lite is a 300-issue subset. Verified is a human-filtered set of 500. These, full SWE-bench, and function or program generation benchmarks are different tests. Model, run budget, and test access also differ. A multi-role scaffold can pass more tasks without proving that concurrency made it better [P1, P2].

| Paper | Mechanism and reported result |
| --- | --- |
| **SWE-agent** | A single agent with a coding-specific tool interface. 12.5% pass@1 on original SWE-bench. A reminder to compare tools and verification, not only number of agents [P3]. |
| **CodeR** | Uses predefined issue-solving task graphs and specialized roles. Reports 28.33% on Lite with one submitted patch per issue. One submission is not the same as one internal attempt [P4]. |
| **MASAI** | Test template, reproduction, edit localization, fix candidates, and ranking by tests. 28.33% on Lite. It separates work stages, not long-lived session routing [P5]. |
| **Agentless** | A fixed localization, repair, and validation pipeline using LLMs. The Oct 2024 revision reports 32.00% on Lite at $0.70 mean cost per task. It is not LLM-free. It shows why a constrained baseline belongs in the comparison [P6]. |
| **HyperAgent** | Planner, Navigator, Code Editor, and Executor. The paper's Full-1 row reports 33.0% Verified and 26.0% Lite, with average 320 s and $1.82 in its results table. This is one configuration, not a comparison of pool sizes [P7]. |
| **MetaGPT** | Standard operating procedures and shared artifacts for software roles. Reports 85.9% and 87.7% pass@1 on HumanEval and MBPP, respectively. Not repo integration [P8]. |
| **ChatDev** | Design, coding, and test roles in a chain. In its generated-app suite, executability was 0.88 versus 0.36 for GPT-Engineer. Mean duration was 148 s versus 16 s, and mean tokens about 22.9k versus 7.2k. Quality can improve while time and cost rise [P9, Tables 1 and 3]. |
| **AgentCoder** | Programmer, test designer, and executor iterate using test feedback. GPT-4 reports 96.3% HumanEval and 91.8% MBPP pass@1. Reported token overhead is 56.9k and 66.3k, below the paper's multi-agent comparisons [P10]. |
| **MapCoder** | Retrieval, planning, coding, and debugging for contest problems. Ranks plans and tries them with feedback from sample I/O. CodeContest pass@1 is 28.5%, near the paper's 29% AlphaCodium pass@5 comparison. It is not a shared-branch merge experiment [P11]. |
| **SWE-Search** | Explores alternatives with tree search and checks candidates with value and discriminator agents. Reports a 23% relative improvement across five models versus its no-MCTS baseline. It spends more inference search; it does not show that all branches ought to be merged [P12]. |

**The newer controlled comparisons are more useful for this design.**

- **CAID:** a central manager makes a dependency plan, gives workers worktrees, and integrates and tests their patches. Compared with single-agent baselines on the same underlying model, it reports gains of 25.6 points on PaperBench and 14.7 on Commit0. Table 2 used 2 engineers on PaperBench and 4 on Commit0. These were not a cap sweep or SWE-bench results [P13].
- **Co-Coder:** builds a static dependency graph, isolates structural hubs, and assigns cohesive groups to workers in dependency order. On 28 repository tasks, the strongest example was CodeProjectEval: 20.1% to 34.1% mean tests passed, 2,756 to 1,315 s, and $1.03 to $0.67 versus sequential. It also compared against file-based splits and Claude teams. It partitioned a known project; it did not classify live follow-ups from speech [P14].
- **Dynamic concurrency:** a 2026 preprint compared native concurrency on/off for Codex, Claude Code, and Kimi Code. It used 354 tasks and 2,124 runs. Mean runtime rose in 14 of 15 agent–benchmark combinations. Total token use was 1.41–3.31× sequential across the agents. On the SWE-bench Verified sample, Claude Code took 27.8 minutes versus 17.5 and lost 24 points in task pass rate. On LoopsBench it gained 14.3 points. This is evidence against always splitting one request, not against running unrelated requests at the same time [P15, Table 3].
- **STORM and semantic conflicts:** STORM mediates shared writes and detects conflicts at write time. It reports +18.7 points on Commit0-Lite and +1.4 on PaperBench versus its worktree-based multi-agent baseline. This is not a reason to let unmediated writers share a directory. The `stale` benchmark tests each patch alone and combined. It found 1 interference run in 834 runs on 417 mined Django pairs after grading correction. In deliberately constructed Django tasks, 97% interfered; a message about the completed change recovered 82% of runs. The constructed rate is not a production incidence estimate [P16, P18].
- **Scaling and failure modes:** Google-led work controlled models, tools, prompts, and compute across 260 configurations. Relative effects ranged from +80.8% on decomposable financial reasoning to −70.0% on sequential planning. These are not coding scores. MAST found design, alignment, and verification failures across 1,600+ traces. OpenCollab shows why actual tool and handoff traces matter: declared roles can be bypassed [P19, P20, P25].

**Routing and scheduling are separate from reasoning quality.** LLMCompiler has a planner emit function dependencies and a runtime dispatch independent calls. It reported up to 3.7× speedup and 6.7× cost savings versus ReAct on its tool-call tasks, not write-agent tasks [P21]. RouteLLM routes to a strong or cheap model, with over 2× cost reduction in some tests. It does not select a branch or session [P22]. SwarmX uses runtime predictions for placement and scaling and reports up to 61.5% less tail latency in its serving tests. TAO places requests with tool-return timing and cache state, reporting up to 26.8% lower latency. These are GPU/CPU serving studies. Borrow the measurements and state signals, not their performance estimates [P23, P24].

### 3. How voice systems delegate, report, and interrupt

| Source | Pattern to borrow |
| --- | --- |
| **DeepMind Talker–Reasoner (2024)** | The talker stays in the dialogue. The reasoner updates a belief state in memory asynchronously. The talker uses the latest available state or waits when necessary. Stale state is a known cost. The demonstration is sleep coaching, not an audio coding benchmark [V1]. |
| **Sierra** | Its engineering post describes a concurrent reasoning graph, prefetch, model selection, and context-aware interim speech. Measure time from the true end of user speech to the first relevant audio, not filler. Voice Sim scenarios include interruptions and real-world audio conditions. This is not a public description of a coding-task scheduler [V2, V3]. |
| **OpenAI** | GPT-Realtime can keep talking with a function pending. The Chat-Supervisor example puts hard work in a text supervisor and returns the result through the voice agent. GPT-Live also documents backends via Responses or client delegation. The application still owns permission, task state, and cancellation policy. Realtime VAD can cancel a reply. Truncate unplayed audio in history; WebSocket clients handle that explicitly. A background Responses job can be polled and canceled separately from playback [V4–V8]. |
| **Pipecat** | Async tools opt in with `cancel_on_interruption=False`. The call can continue, and the tool can push interim results. Model-initiated cancellation is an additional opt-in. This is a useful distinction between cutting off speech and canceling work [V9]. |
| **LiveKit** | Async tools can send explicit `ctx.update()` messages. Delayed filler only plays in quiet. Cancellation is opt-in; there are duplicate-call policies and session-scoped tools that can outlive a handoff. Use real status for milestones and suppress filler when a result is ready [V10]. |
| **Gemini Live** | Non-blocking functions let speech continue on supported models. Where supported, send the result `SILENT`, `WHEN_IDLE`, or `INTERRUPT`. Check model support: Gemini 3.8 Live supports scheduling; the Extended Thinking variant is async-only without those scheduling modes; 3.1 Flash Live Preview is synchronous. VAD interrupts generation. The host must decide separately what happens to an external job that already started [V11, V12]. |
| **Jarvis (2026)** | A typed coordinator reads a versioned task ledger. Code checks versions before execution and before speaking. It counts delivery only after playback. On one fixed front/back model comparison it took τ-Voice successes from 29 to 192 of 278. That contrast evaluates coordination, not coding correctness [V13]. |

Recent voice tests offer two other ideas. EchoChain injects updates at a fixed point in assistant speech and compares the same cases without interruption. No evaluated model reached 50% on its interrupted tasks. Speculative Interaction Agents overlaps environment work and dialogue. It reports 1.3–1.7× speedups for tested cloud APIs with small accuracy losses. For Pi, prefetch context or run read-only lookups before certainty. Do not start speculative writes [V14, V15].

### 4. How to tell whether new work belongs with open work

Start with **what must ship together**. A user-selected item or explicit “in the voice settings task” is a strong signal. Conductor, Jules, and Devin give the user explicit targets or work packages [S10, S12, S13, S22]. This is high precision, but it misses “make that smaller” when the reference is unstated.

Use **semantic similarity** to shortlist work items based on the goal and stable aliases. A cheap lexical score or embeddings can do this without a second generative routing call. Compare top candidates with a confidence margin. Do not use topic similarity as permission to write on another branch. Two settings changes can be unrelated; a correction with different vocabulary can still be the same task. I found no primary comparison that establishes a best similarity threshold for live coding follow-ups.

Use **file and dependency overlap** as a risk signal, not an intent signal. Start with explicit paths, symbols, and module ownership. Add recent diffs and a small import graph. If needed, use a read-only scout to propose a scope. A shared manifest or interface can couple jobs in different files. Two edits in the same file may have no logical dependency. Co-Coder's graphs help decide which writes to group or order. The `stale` tests show why path checks are not enough [P14, P18].

Give an **LLM classifier** only the current, eligible candidates with goals and versions. Ask it for a typed proposal: amend, append, depends on, new, or ask. Validate that proposal in code. Do not let a guessed task ID or obsolete snapshot launch writes. A user-facing question is preferable when two choices would produce meaningfully different changes [V13].

### 5. What to measure and how to run a fair test

Use two benchmarks. The first tests routing, delivery, and admission without model noise. Extend the stub in [`test-harness/`](../test-harness/README.md) with a fake worker queue and playback events. The existing harness tests UI and settings, not routing accuracy. Replay at least 30 scripted calls with expected targets, ordering, branch ownership, and accepted or canceled states. Include restarts, simultaneous admissions at the cap, misheard references, and same-folder fallbacks. Use scheduled events, not synthetic CPU load.

The second uses real workers in test repositories pinned to the same commits. Use a held-out set of about 30 call scenarios across independent bursts, related follow-ups, coupled plans, and overlapping writes. Include new tasks while main is working, and after a fork finished. Replay paired transcripts with the same arrival times as far as possible. Randomize variant order. Repeat stochastic runs and separate cold and warm starts. Fix model, prompt budget, setup, and test commands. Use a recorded audio subset for end-to-end latency and barge-in. Test only on isolated test data, not live calls or repositories.

| Measure | Start and end |
| --- | --- |
| **Speech latency** | True end of user audio to first relevant audio, p50 and p95. Log filler and first token separately. Also measure speech-start interrupt to audio silence [V2, V14]. |
| **Work latency** | Finalized intent to accepted, worker started, first useful result, first verified result, and all verified results. Split queue, startup, execution, integration, and spoken delivery. Report timeout rate. Do not drop failures from latency and cost accounting. |
| **Throughput and cost** | Verified changes per hour under a fixed budget. Count model calls, billed and cached tokens, tests, retries, queue age, rate limits, and time spent resolving conflicts. Report dollars per verified change, including failed attempts. |
| **Quality and conflicts** | Hidden acceptance tests plus regression tests. Count wrong-branch edits, merge conflicts, clean-but-broken merges, stale messages, and human rework. Run A alone, B alone, and A+B on the target. Only A+B failing is an integration failure [P1, P2, P18]. Test each dependency as well as the overall task [P17]. |
| **Dialogue and routing** | Score destination and action against human labels. Report unnecessary clarification, task loss, stale answers, and work that starts without acceptance. Dialogue SWE-Bench and SWE-Journey simulate user personas and evolving requests. Copy the idea, but use known expected state in the scheduler tests [P26, P27]. |

Use the current code and talker-picks modes, plus serial, as baselines. Change one policy at a time. Compare paired outcomes and report uncertainty and raw counts by scenario. The controlled concurrency study switches one feature on or off on the same tasks; OpenCollab logs whether the planned roles actually run [P15, P25]. Use a pass condition from the alternatives only after the correctness guards pass. Pick the smallest policy and capacity on the measured quality, latency, and cost frontier. No cited public benchmark answers the exact question for Pi's call traffic.

## Sources

Research checked on **2026-11-25**. I opened the sources below. Paper dates are first arXiv postings, with the revision noted when relevant. Undated pages show the date checked. Google search returned HTTP 429. The SearXNG JSON fallback returned results with `unresponsive_engines` warnings. Google and Qwant reported access denied, Brave and Yep returned HTTP errors, and some queries also flagged Yahoo, Naver, or Seznam. Those were partial searches. I followed discovery results to arXiv abstracts and full texts, official documentation, engineering posts, or source code. Product pages show documented behavior, not comparable benchmark results.

### Systems and Git

- **S1.** [Building effective agents](https://www.anthropic.com/research/building-effective-agents) — Anthropic, 2024-12-19.
- **S2.** [Create custom subagents](https://code.claude.com/docs/en/sub-agents) — Claude Code docs, undated; checked 2026-11-25.
- **S3.** [Orchestrate teams of Claude Code sessions](https://code.claude.com/docs/en/agent-teams) — Claude Code docs, undated; checked 2026-11-25.
- **S4.** [Building a C compiler with a team of parallel Claudes](https://www.anthropic.com/engineering/building-c-compiler) — Anthropic, 2026-02-05.
- **S5.** [Introducing Codex](https://openai.com/index/introducing-codex/) — OpenAI, 2025-05-16.
- **S6.** [Worktrees](https://developers.openai.com/codex/app/worktrees) — OpenAI docs, undated; checked 2026-11-25.
- **S7.** [Codex multi-agent workflows](https://developers.openai.com/codex/multi-agent) — OpenAI docs, undated; checked 2026-11-25.
- **S8.** [Cloud Agents](https://cursor.com/docs/cloud-agent) — Cursor docs, undated; checked 2026-11-25.
- **S9.** [Scaling long-running autonomous coding](https://cursor.com/blog/scaling-agents) — Cursor, 2026-01-14.
- **S10.** [Advanced Capabilities: orchestrate managed Devins in parallel](https://docs.devin.ai/work-with-devin/advanced-capabilities) — Devin docs, undated; checked 2026-11-25.
- **S11.** [Copilot on GitHub](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github) — GitHub docs, undated; checked 2026-11-25. See also [GitHub Copilot: Meet the new coding agent](https://github.blog/news-insights/product-news/github-copilot-meet-the-new-coding-agent/) — 2025-05-19.
- **S12.** [Jules overview and quickstart](https://jules.google/docs/) — Google docs, undated; checked 2026-11-25. See also [Jules, Google's asynchronous coding agent, is now in public beta](https://blog.google/technology/google-labs/jules/) — Google, 2025-05-20.
- **S13.** [Jules REST reference: sessions](https://developers.google.com/jules/api/reference/rest/v1alpha/sessions) — Google docs; checked 2026-11-25.
- **S14.** [Task Tool Set](https://docs.openhands.dev/sdk/guides/task-tool-set) — OpenHands docs, undated; checked 2026-11-25.
- **S15.** [Parallel Tool Execution](https://docs.openhands.dev/sdk/guides/parallel-tool-execution) — OpenHands docs, undated; checked 2026-11-25.
- **S16.** [Software Factory](https://docs.openhands.dev/openhands/usage/use-cases/software-factory) — OpenHands docs, undated; checked 2026-11-25.
- **S17.** [SWE-agent batch runner source](https://raw.githubusercontent.com/SWE-agent/SWE-agent/main/sweagent/run/run_batch.py) — SWE-agent, `main` as read on 2026-11-25.
- **S18.** [Factory Missions](https://docs.factory.com/features/missions/overview) — Factory docs, undated; checked 2026-11-25.
- **S19.** [Droid CLI reference](https://docs.factory.com/droid-cli/cli-reference) — Factory docs, undated; checked 2026-11-25.
- **S20.** [Sculptor: the extensible, parallel coding workspace you own](https://imbue.com/product/sculptor/) — Imbue, undated; checked 2026-11-25.
- **S21.** [How we made sandboxed coding agents 10x faster to start](https://imbue.com/blog/containers) — Imbue, 2025-11-17.
- **S22.** [Conductor workflow](https://www.conductor.build/docs/concepts/workflow) and [Workspaces and branches](https://www.conductor.build/docs/concepts/workspaces-and-branches) — undated; both checked 2026-11-25.
- **S23.** [Containing Agent Chaos](https://dagger.io/blog/agent-container-use/) — Dagger, 2025-06-14. [Container Use source](https://github.com/dagger/container-use) — checked 2026-11-25.
- **S24.** [Workspaces Overview](https://vibekanban.com/docs/workspaces/index) — Vibe Kanban docs, undated; checked 2026-11-25.
- **S25.** [Git Operations](https://vibekanban.com/docs/workspaces/git-operations) — Vibe Kanban docs, undated; checked 2026-11-25.
- **S26.** [git-merge-tree](https://git-scm.com/docs/git-merge-tree) — Git reference, checked 2026-11-25.
- **S27.** [Managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) — GitHub docs, undated; checked 2026-11-25.

### Papers and coding evaluations

- **P1.** [SWE-bench: Can Language Models Resolve Real-World GitHub Issues?](https://arxiv.org/abs/2310.06770) — 2023-10-10.
- **P2.** [Introducing SWE-bench Verified](https://openai.com/index/introducing-swe-bench-verified/) — OpenAI, 2024-08-13.
- **P3.** [SWE-agent: Agent-Computer Interfaces Enable Automated Software Engineering](https://arxiv.org/abs/2405.15793) — 2024-05-06.
- **P4.** [CodeR: Issue Resolving with Multi-Agent and Task Graphs](https://arxiv.org/abs/2406.01304) — 2024-06-03; v3 2024-06-11.
- **P5.** [MASAI: Modular Architecture for Software-engineering AI Agents](https://arxiv.org/abs/2406.11638) — 2024-06-17.
- **P6.** [Agentless: Demystifying LLM-based Software Engineering Agents](https://arxiv.org/abs/2407.01489) — 2024-07-01; v2 2024-10-29. [PDF](https://arxiv.org/pdf/2407.01489).
- **P7.** [HyperAgent: Generalist Software Engineering Agents to Solve Coding Tasks at Scale](https://arxiv.org/abs/2409.16299) — 2024-09-09; v3 2025-09-05. [Full text](https://arxiv.org/html/2409.16299).
- **P8.** [MetaGPT: Meta Programming for A Multi-Agent Collaborative Framework](https://arxiv.org/abs/2308.00352) — 2023-08-01; v7 2024-11-01.
- **P9.** [ChatDev: Communicative Agents for Software Development](https://arxiv.org/abs/2307.07924) — 2023-07-16; v5 2024-06-05. [Full text](https://arxiv.org/html/2307.07924).
- **P10.** [AgentCoder: Multi-Agent-based Code Generation with Iterative Testing and Optimisation](https://arxiv.org/abs/2312.13010) — 2023-12-20; v3 2024-05-24.
- **P11.** [MapCoder: Multi-Agent Code Generation for Competitive Problem Solving](https://arxiv.org/abs/2405.11403) — 2024-05-18.
- **P12.** [SWE-Search: Enhancing Software Agents with Monte Carlo Tree Search and Iterative Refinement](https://arxiv.org/abs/2410.20285) — 2024-10-26.
- **P13.** [Effective Strategies for Asynchronous Software Engineering Agents](https://arxiv.org/abs/2603.21489) — 2026-03-23; v2 2026-07-08. [Full text](https://arxiv.org/html/2603.21489); [PDF](https://arxiv.org/pdf/2603.21489).
- **P14.** [When Parallelism Pays Off: Cohesion-Aware Task Partitioning for Multi-Agent Coding](https://arxiv.org/abs/2606.00953) — 2026-05-31. [Full text](https://arxiv.org/html/2606.00953); [PDF](https://arxiv.org/pdf/2606.00953).
- **P15.** [When Sub-Agents Work in Parallel: The Promises and Pitfalls of Dynamic Concurrency in Long-Horizon Coding Tasks](https://arxiv.org/abs/2610.10263) — 2026-10-07. [Full text](https://arxiv.org/html/2610.10263); [PDF](https://arxiv.org/pdf/2610.10263).
- **P16.** [Multi-agent Collaboration with State Management](https://arxiv.org/abs/2605.20563) — 2026-05-19.
- **P17.** [AsynCodeBench: Benchmarking Collaboration of Asynchronous Multi-Agent Systems in Software Engineering](https://arxiv.org/abs/2609.32662) — 2026-09-26. 19 tasks and 52 directed dependencies with executable checkers.
- **P18.** [Passes Alone, Fails Together: Benchmarking Semantic Coordination in Parallel LLM-Agent Development](https://arxiv.org/abs/2609.25396) — 2026-09-21. [Full text](https://arxiv.org/html/2609.25396); [PDF](https://arxiv.org/pdf/2609.25396).
- **P19.** [Towards a Science of Scaling Agent Systems](https://arxiv.org/abs/2512.08296) — 2025-12-09; v3 2026-04-08. [PDF](https://arxiv.org/pdf/2512.08296).
- **P20.** [Why Do Multi-Agent LLM Systems Fail?](https://arxiv.org/abs/2503.13657) — 2025-03-17; v3 2025-10-26.
- **P21.** [An LLM Compiler for Parallel Function Calling](https://arxiv.org/abs/2312.04511) — 2023-12-07; v3 2024-06-05. [PDF](https://arxiv.org/pdf/2312.04511).
- **P22.** [RouteLLM: Learning to Route LLMs with Preference Data](https://arxiv.org/abs/2406.18665) — 2024-06-26; latest checked revision 2025-02-23.
- **P23.** [SwarmX: Agentic Scheduling for Low-Latency Agentic Systems](https://arxiv.org/abs/2606.21401) — 2026-06-19; v2 2026-06-28.
- **P24.** [TAO: Tool-Aware Joint Scheduling for LLM-Based Agentic Serving](https://arxiv.org/abs/2610.37230) — 2026-10-27.
- **P25.** [OpenCollab: A Multi-Agent Coding Framework with Programmable Collaboration and Controllable Runtime](https://arxiv.org/abs/2609.38345) — 2026-09-29; v3 2026-10-18.
- **P26.** [Dialogue SWE-Bench: A Benchmark for Dialogue-Driven Coding Agents](https://arxiv.org/abs/2606.13995) — 2026-06-12.
- **P27.** [SWE-Journey: Towards More Realistic Evaluation of Coding Assistants through Long-Horizon, Multi-Turn Interaction](https://arxiv.org/abs/2610.11559) — 2026-10-08.

### Voice and interruptions

- **V1.** [Agents Thinking Fast and Slow: A Talker-Reasoner Architecture](https://arxiv.org/abs/2410.08328) — Google DeepMind, 2024-10-10. [Full text](https://arxiv.org/html/2410.08328); [PDF](https://arxiv.org/pdf/2410.08328).
- **V2.** [Engineering low-latency voice agents](https://sierra.ai/blog/voice-latency) — Sierra, 2025-10-09.
- **V3.** [Voice Sims: testing real conversations before real customers](https://sierra.ai/blog/voice-sims-test-agents-in-real-world-conditions-before-they-talk-to-your-customers) — Sierra, 2025-09-11.
- **V4.** [Introducing gpt-realtime](https://openai.com/index/introducing-gpt-realtime/) — OpenAI, 2025-08-28.
- **V5.** [Realtime conversations](https://developers.openai.com/api/docs/guides/realtime-conversations) — OpenAI docs, undated; checked 2026-11-25.
- **V6.** [GPT-Live: Delegation and tools](https://developers.openai.com/api/docs/guides/live-delegation.md) — OpenAI docs, undated; checked 2026-11-25.
- **V7.** [OpenAI Realtime Agents](https://github.com/openai/openai-realtime-agents) — OpenAI example source, checked 2026-11-25.
- **V8.** [Background mode](https://developers.openai.com/api/docs/guides/background) — OpenAI Responses API docs, undated; checked 2026-11-25.
- **V9.** [Function Calling](https://docs.pipecat.ai/pipecat/learn/function-calling) — Pipecat docs, undated; checked 2026-11-25.
- **V10.** [Async tools](https://docs.livekit.io/agents/logic/tools/async/) — LiveKit docs, undated; checked 2026-11-25.
- **V11.** [Tool use with Live API](https://ai.google.dev/gemini-api/docs/live-api/tools) — Google docs, checked 2026-11-25.
- **V12.** [Live API capabilities guide](https://ai.google.dev/gemini-api/docs/live-api/capabilities) — Google docs, checked 2026-11-25.
- **V13.** [Jarvis: Coordination Deserves a Brain of Its Own in Agentic Interactive Models](https://arxiv.org/abs/2610.23804) — 2026-10-16. [Full text](https://arxiv.org/html/2610.23804); [PDF](https://arxiv.org/pdf/2610.23804).
- **V14.** [EchoChain: A Full-Duplex Benchmark for State-Update Reasoning Under Interruptions](https://arxiv.org/abs/2604.16456) — 2026-04-08.
- **V15.** [Speculative Interaction Agents: Building Real-Time Agents with Asynchronous I/O and Speculative Tool Calling](https://arxiv.org/abs/2605.13360) — 2026-05-13; v2 2026-05-14.
