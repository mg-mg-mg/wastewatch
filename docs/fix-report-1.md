# WasteWatch fix round 1

**D1** Cache hits return a short reference to the original call. The scripted v1 test checks the model input, the hit span's result and source ID, and one boolean cache hit in the ledger. Audit tests also verify legacy string cache markers.

**D2** The audit attributes estimated tokens to verified tool responses in later chat inputs and gives duplicate calls precedence over context bloat. Failed tool retries and loops report timing or call counts with zero estimated tokens. The checkout-429 regression verifies zero waste after three failures and one delivery. Separate tests cover duplicate and context accounting, ambiguous responses, and usage coverage.

**D3** v1 makes at most two tool attempts with 500 ms between attempts after a 429. v0 retains five immediate attempts. The ledger test uses four injected failures to verify both limits on the same fixture and one injected failure to verify v1 succeeds on attempt two after the delay. Each injected failure consumes one attempt, so v1 cannot succeed on its second attempt if the fixture injects two or more consecutive failures.

**D4** The agent applies malformed-argument faults and checks the batch before running any tool. v1 follows the rejected call's result with a repair instruction naming that call and marks the rejection span. The scripted fixture test places the malformed call after a timeline write and checks that both modes skip the write and only v1 adds the repair message.

**D5** The agent retries transient endpoint failures with a separate chat span per attempt, and the benchmark records retry counts and per-attempt timing with a fresh timeout for each call. The scripted test returns two HTTP 500 failures before a successful response and checks three spans on one turn, usage present only on success, and two retries in the outcome. An offline CLI smoke test also checks benchmark retry counts when the endpoint recovers and when all attempts fail.

**D6** Span tests verify host-based provider names and distinct requested and returned models. The offline benchmark test checks Sentry client closure, separate completion and flush status, failure counts, pooled chat latency p95, endpoint and error redaction, and demo pairs matched by fixture and repetition. Only completed runs with a successful flush contribute to metrics or examples. Older records lack flush evidence and stay excluded. Offline checks of all five commands verified the median wall-time label, demo run count, and audit pricing from `WASTEWATCH_ASSUME_PRICE`. Live delivery was outside the offline test scope.

## Round 2

**A** Only successful reads enter duplicate detection. The checkout-429 recovery test in `src/agent/loop.test.ts` verifies that two failed attempts followed by a successful read and one delivery produce zero estimated waste.

**B** The audit counts verified structured responses once per responding turn. The duplicate and context bloat tests in `src/audit/detect.test.ts` cover failed attempts, repeated turns, missing reference sources, escaped text and the free first delivery.

**C** The usage coverage test in `src/audit/detect.test.ts` checks the measured token line, the calculated cost for one priced call out of four and the estimated waste line. It also checks that an unknown model yields `cost n/a` for published prices.

**D** Unknown models use `WASTEWATCH_ASSUME_PRICE` in USD per million input tokens and triple that rate for output. The CLI uses the same input rate for waste. The pricing tests in `src/telemetry/cost.test.ts` check published rates, a $1.25 assumption and an unset variable. The benchmark test checks the calculated span cost and `gen_ai.cost.assumed`.

**E** Input and cost medians require completed, flushed runs with usage on every chat. The comparison test in `src/bench.test.ts` checks coverage counts, zero eligible pairs with an unavailable delta, and a single fixture and repetition pair with 50% less input. It verifies that model, endpoint and temperature mismatches leave the saved results intact.

**F** Each cell has a 300-second deadline, configurable through `WASTEWATCH_RUN_TIMEOUT_MS`. The stalled-cell test in `src/bench.test.ts` stalls the second v0 chat, verifies that the failed record retains both attempted turns and checks that v1 finishes.
