# Side-run limit experiment (test 3)

**Simulator: cap 4 with the shared FIFO meets both limits at 8% slowdown. The full browser replay is pending.** The implemented default remains 3.

## Simulated results

Each row uses 200 paired seeds per workload. The simulator uses lognormal task times with a 6 min median and log-scale standard deviation 0.6. Workload (b) has a 20 min first job and draws the other times from the same distribution restricted to 2–5 min. Workload (c) draws a 0.3 conflict probability per pair. Work can overlap before the conflict is known. The later task waits for earlier conflicting work to finish, then uses 50% extra work. It holds its slot during this wait. The slowdown applies to work in progress, not setup or blocked time.

Main is not available in these tests except in the cap 0 control. Throughput is completions divided by elapsed time. For (d), the clock runs for at least 60 min and includes the time to finish waiting work. The JSON output also gives the count at 60 min. The mixed measure pools (b), (c), and (d). The percentiles use all tasks in those replays. Ask-to-start time includes setup. Agent-minutes count time from reservation to end, including setup and blocked time. Agent-minutes and rework minutes are means per replay.

| Slowdown per extra run | Smallest cap that meets both limits | Best tasks/h | Best p95 done (min) | Selected tasks/h | Selected p95 done (min) | Selected p95 wait reduction vs least-busy |
|---:|---:|---:|---:|---:|---:|---:|
| 0% | 3 FIFO | 19.097 | 20.333 | 18.249 | 21.119 | 50.5% |
| 8% | 4 FIFO | 18.139 | 22.495 | 17.835 | 22.655 | 40.6% |
| 15% | 4 FIFO | 17.304 | 24.711 | 16.974 | 25.224 | 43.7% |

At 8%, cap 3 FIFO completes 17.2295 tasks/h. The cutoff is 17.2323 tasks/h. Its p95 done of 24.133 min is below the 24.744 min limit. This miss is small; it does not justify a default change without more evidence. Cap 4 FIFO decreases p95 wait from 12.597 to 7.486 min on the mixed set and from 22.169 to 8.341 min on (b). All 6,800 tasks in each mixed arm and cap finish. Cap 4 FIFO uses 98.310 agent-minutes and 3.198 rework minutes per replay. The corresponding least-busy values are 97.013 and 3.032 min.

## Checks and replay

Run from `prototypes/voice-call/` in `/home/nohj/pi-pocket-voice-concurrency`:

```sh
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node test-harness/concurrency-sim.mjs
VCP_QUEUE=1 VCP_TYPECHECK=1 systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node test-harness/concurrency-check.mjs
```

`concurrency-check.mjs` opens an isolated test app without a listener. It calls the extension's HTTP route adapter and uses timed faux responses. Both arms at caps 3, 4, and 6 finished all 48 tasks. Peak active side sessions matched each cap. Duplicate claims failed. Cap 0 ran 8 tasks in order on main. With a limit of 2 and retention of 4, the control retained 3 sides after 9 tasks. The fresh-start path and drop-in type check passed. The extension build passed.

The background tool refused to start a process in the subagent session. Run the next command with the background tool in a main session. It uses the supplied `test-harness/serve-copy.ts` and one browser. It stops each test copy before it starts the next one. It takes about 14 minutes. Optional `CAP ARM` arguments run one case (`3`, `4`, or `6`; `least` or `fifo`).

```sh
cd /home/nohj/pi-pocket-voice-concurrency/prototypes/voice-call
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node test-harness/concurrency-live.mjs
```

The replay uses 8 sleep tasks of 20–120 s on the test copy. It checks the peak, one start and one end per task, FIFO order, and the p95 ordering of the arms. It saves copies of `vcp-tasks.jsonl` in `test-harness/.concurrency-runs/`. Sleep tasks cannot measure real model speed, provider limits, or merge conflicts.

## Prototype boundaries

`VCP_FORK_CAP` limits voice work in side sessions for each main session. `VCP_MAX_SIDE_SESSIONS` limits the saved pool. An explicit side target still goes to that side. With `VCP_QUEUE=1`, a free side takes the first unassigned task. With the setting off, least-busy assigns overflow to a side before it can run. Both arms submit one job per run so each job has a separate timing record. A steer joins an existing run.

The server reserves capacity and tells a signed-in tab of the person who asked. The tab claims the send and uses the usual submit route. If no tab is open, work that needs a send waits until a tab returns. The queue does not survive a server restart. The cap does not govern work that a person submits directly outside the call. The task log has IDs, sessions, timestamps, and run outcomes. It does not record the task text or verify the result.
