# Voice call prototype check

Run from `prototypes/voice-call/`. Build the drop-in first.

```sh
GOMAXPROCS=2 systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node build.mjs
node test-harness/serve.mjs
```

Open the localhost URL that the server prints. The page uses the built drop-in with a stub Pocket. It reads the installed Pocket CSS and drawing libraries but does not change them. It does not connect to Pocket, use a microphone, or download models.

```sh
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node test-harness/check.mjs
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node --experimental-test-module-mocks test-harness/check-core.mjs
```

`check.mjs` checks layout and sheet controls and tests call states with media stubs. It saves the six images in `test-harness/screenshots/`. Set `VCP_CHECK_WORK_ONLY=1` to check only receipt speech, interruption, and result acknowledgements without writing screenshots. `check-core.mjs` tests the settings routes in a temporary folder and checks that the capture worklet sends no audio frames while muted.

The session work tests use a temporary Pi Pocket and scripted workers. No microphone, live sessions, or model provider is used.

```sh
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node test-harness/task-handling-check.mjs
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- env VCP_CHECK_FRESH=1 node test-harness/concurrency-check.mjs
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- env VCP_CHECK_WORK_ONLY=1 node test-harness/check.mjs
```
