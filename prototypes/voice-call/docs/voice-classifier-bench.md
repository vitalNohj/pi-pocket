# Voice classifier: source review and synthetic benchmark

## Answer

The existing experimental `host.classify` API can express voice intent and session affinity as custom choice, bool, and score questions for a generic classifier. It does not need a core API change for that design. A generic provider must be configured, and its behavior and latency remain unmeasured here. The extension must handle absence, errors, deadlines, ambiguous results, and consent for data sent off-machine.

`local/pulse-nano` cannot answer a new voice intent or affinity schema. It accepts only the six specialist schemas matched by its serializer, not arbitrary instructions. Its existing PiP session-search head can rank topical affinity, but it cannot distinguish work intent, dependencies, stops, approvals, or no-ops. Do not treat its scores as permission to act.

## Source and environment

- Read-only source checkout `/home/nohj/pi-pocket`, commit `ece290f91da30f3746f7ae7b8f2c1dd8de4468a9`; the voice checkout was at `f67e540e62fdca54c2e59adab71af0ee1d935915` when this note was written. The check used Node v24.21.0, Linux, and a systemd CPU quota of 200%.
- [Host contract](/home/nohj/pi-pocket/docs/extensions/reference/host.md#classify), [request validation and dispatch](/home/nohj/pi-pocket/src/server/classify.ts), [local implementation](/home/nohj/pi-pocket/src/server/local-classifier.ts), [local matcher](/home/nohj/pi-pocket/src/server/local-classifier/serialize.ts), [head implementation](/home/nohj/pi-pocket/src/server/local-classifier/heads.ts).
- The classifier selection was absent in the read-only config snapshot. `auth.json` had no provider entries. The known TypeSafe, Cloudflare and OpenAI environment credential variables were absent; their providers were not configured in `models.json`. This is not proof that every conceivable credential source is absent. There was no selected generic model to call, so no generic call was attempted or accepted. No real calls, session data, live server, or live database were used.
- An installed read-only local bundle and runtime were used through explicit paths; scratch state and output were under `/tmp/voice-classifier-bench`. The bundle was Pulse Nano v0.4.0, `local/pulse-nano`, 123.3 MiB, backbone `tools/pulse-nano/data/backbone-68m`, dynamic INT8 backbone with FP32 heads. The runtime uses ONNX Runtime Node 1.31.1 and Hugging Face tokenizers 0.1.3 as pinned in the local source. Status was `ready` and the calls were accepted.
- Model catalog examples, not tested calls: `typesafe/jev-latest` (text/image, 64,000 context); `cloudflare-workers-ai/@cf/cloudflare/clef` (text/image, 65,536 context); `openai/gpt-6-luna` (text/image, 922,000 context). These are local Pi model metadata, not a guarantee of provider availability: [TypeSafe catalog](/home/nohj/pi-pocket/node_modules/@earendil-works/pi-ai/dist/providers/data/typesafe.json), [Cloudflare catalog](/home/nohj/pi-pocket/node_modules/@earendil-works/pi-ai/dist/providers/data/cloudflare-workers-ai.json), [OpenAI catalog](/home/nohj/pi-pocket/node_modules/@earendil-works/pi-ai/dist/providers/data/openai.json).

## What the API really supports

`classify({model?, state, images?, questions})` accepts arbitrary JSON state and one or more typed questions. Choice criteria map labels to meanings; score criteria list ordered levels; bool criteria define true and false. Answers contain a choice and probabilities/confidence, a score and confidence, or a bool probability. The remote model receives the supplied state and images. The contract supports questions such as intent, whether an utterance depends on another task, and affinity to a candidate session. Whether a provider actually answers a particular schema well is not established by the contract.

The local matcher has six exact task shapes: `outcome` with completed/needs_input/blocked/unclear; `verdict` with progressing/looping/stuck; `triage` with question/bug/feature/chat/spam/injection; `look` with clean/secret; `remember` with yes/no; and PiP search `s0`, `s1`, … score questions over `state.query` and `state.sessions`. The matcher checks IDs, labels and state shape, not semantic equivalence of instructions. Renaming a voice question to a matching existing head does not train that head or make its answer a voice intent. A true novel local voice head needs new model training, bundle and matcher/runtime support, not only a new question.

Built-in examples: [PiP search](/home/nohj/pi-pocket/src/server/extensions/pip.ts) scores up to eight candidates in one call and preserves previous order if any score is missing or a 5 s deadline fails; [memory](/home/nohj/pi-pocket/src/server/extensions/memory.ts) and [run outcomes](/home/nohj/pi-pocket/src/server/extensions/run-outcomes.ts) use 1.5 s deadlines; [relay triage](/home/nohj/pi-pocket/src/server/extensions/relay-triage.ts) uses 5 s. `withDeadline` races the call but does not cancel underlying work. Do not assume a timeout stops the provider call.

## Benchmark

The script defines 24 short synthetic spoken utterances and labels before inference: 3 each for new work, follow-up, parallel, dependent, status, ambiguous, stop/approval, and casual/no-op/correction. Each row has two synthetic session titles. For 19, one title was labeled more topically relevant; for 5, no unique target was labeled. This is a topical-ranking test, **not** a benchmark of intent classification, speech recognition, real-session routing, or safe actions. The paired titles are deliberately simple and often repeat vocabulary from the utterance.

One `classifyThrough` call per row asked the actual supported `session_route` head for `s0` and `s1`, serially. All **24/24 calls were accepted**, with zero errors. The higher score selected the labeled title for **19/19** scorable rows; there were no topical ranking misses. For all **5/5** ambiguous or no-target rows, the higher-score rule nevertheless chose a session. This is a failure to abstain, not five additional correct classifications. The stop/approval rows show only topical relevance; no stop or approval detection was tested. In row 21 the winning margin was only 0.00029, illustrating why a rank alone cannot authorize action.

End-to-end per-call latency, 24 serial calls with two candidates each: **p50 55.8 ms, p95 64.6 ms**, nearest-rank percentiles. The cold first call was **1,417.9 ms**; it is included, but falls above p95 with this small sample. Excluding it, warm p50 was **55.8 ms** and p95 **62.3 ms**. These are one shared-machine run, not a production latency guarantee. The built-in cache was enabled, though the test inputs were distinct. No latency is attributed to unsupported voice intent or to a remote provider.

An actual custom `intent` choice request to `local/pulse-nano` was **rejected before inference** with: `host.classify: local/pulse-nano (experimental) supports run outcomes, stall verdicts, memory suggestions, PiP search, and relay inbound/outbound screening; images and custom schemas need a cloud classifier.` No accuracy or inference latency is claimed for that rejected request.

### Resource-control note

The first exploratory run was CPU-quota limited but accidentally used core's default ONNX intra-op setting of 4 threads, above the requested 2-worker limit. Its timings are discarded. The reported rerun patches only the in-process ONNX `InferenceSession.create` options to 2 intra-op threads and 1 inter-op thread; it does not change core or the installed runtime. The reported measurements therefore use a different thread setting from unmodified core. Calls were serial, so concurrency was 1.

## Fallback and decision

- Check `host.classify` exists (older than 0.31.0 may lack it), and check model selection. Catch rejection, invalid/missing answers, and deadlines. Do not silently assume a local custom voice question works.
- Route uncertain, ambiguous, low-evidence or no-target speech to the owning session for clarification or normal handling. Topical ranking alone must not spawn work, approve, stop, or establish dependencies. Keep explicit confirmation and authorization in the extension's control flow.
- An opt-in generic classifier can return custom structured decisions through the existing API, but send it only the minimum synthetic or user-consented state. Validate its answers and test with the actual selected provider before using it. Ask a user to configure credentials; do not acquire or work around them.
- If offline semantic voice intent is a requirement, a new local model head and core support are needed. If the extension can use a configured generic classifier and conservative fallback, no core change is needed.

## Reproduce

The exact labeled dataset, request construction, in-process 2-thread override, per-row output, and percentile calculation are in `/tmp/voice-classifier-bench/run.mjs`. The exact measured output is `/tmp/voice-classifier-bench/results-2threads.jsonl`. `/tmp` is temporary and may be cleaned by the system. The script reads the installed model and runtime from `/home/nohj/.pi-pocket/models/`, never the database or server, and uses `/tmp/voice-classifier-bench/data` as the local data directory. It requires the same checkout and installed bundle/runtime. Run:

```sh
mkdir -p /tmp/voice-classifier-bench/data
cd /home/nohj/pi-pocket
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- \
  node /tmp/voice-classifier-bench/run.mjs
```
