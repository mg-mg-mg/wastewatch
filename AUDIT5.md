# WasteWatch independent audit, round 5

**FAIL · 90/100 · `4ebf4cd208feaa43d4a0391a15f8740b4b5ed667`**

**Five of the six original defects are closed.** The specific implementation fixes in 1–5 and A–F pass. Item 6 remains open. The current writers protect new paired comparisons, but the reader can still present assumed prices from older results as savings. The demo chooses the right direction but mislabels part of the sub-percent range. The documents still disagree with the code, including the final receipt claim in `DEMO.md:89–91`.

Missing external evidence costs **0 points**. The deductions below cover reproducible behavior and present-tense claims only. Source, test and fixture paths below are relative to `src/`. Document paths are relative to the repository root.

## Verification

I compared HEAD with `b202a94`, read the five test files and used read-only, in-memory checks for the formatter, results parser, fixture sizes and audit inputs. All commands used `PATH=/workspace/.tools/bin:$PATH GOMAXPROCS=1 GOGC=30`. No network or browser was used.

| Check | Result |
|---|---|
| `bun test` | **PASS**. Bun 1.4.5, 42 passed, 0 failed, 327 expectations across five files in 7.43 s. Sentry warned that diagnostics-channel injection was missing. |
| `bun run typecheck` | **PASS**. Exit 0, no diagnostics. |
| `bun run lint` | **PASS**. Exit 0, no diagnostics. |
| `bun run fmt:check` | **PASS**. Exit 0, all 23 matched files formatted. |
| Clean `git status` | **FAIL**. Before and after the gates the only entry was `?? docs/audit-prompt-5.md`. Tracked and staged diffs were empty. The report adds `?? AUDIT5.md`. Leave the pre-existing prompt intact and have its owner commit or move it before requiring a clean checkout. **0 points** for this workspace condition. |
| `git ls-files -- bench/results.json runs/ demo/index.html` | **PASS**. Empty output. `git check-ignore -v --no-index` confirmed `.gitignore:7–9`. |

## Changes since round 4

| Claim | Verdict | Implementation and actual assertion |
|---|---|---|
| Paired direction and equality | **PASS** | `demo/build.ts:26–31,95–103` compares the original paired medians for direction and equality. `bench.test.ts:192–202` builds HTML for a baseline of 1,000 and checks 1,100 → “10% more”, 1,001 → “less than 1% more”, 1,000 → “unchanged”, 999 → “less than 1% less” and 900 → “10% less”. |
| All changes below 1% labeled as such | **FAIL** | The same test covers ±0.1% only in that range. Line 30 rounds before line 31 chooses the sub-percent label. I ran the formatter from that file with 1,000 → 1,005 and 1,000 → 991. It returned “1% more” and “1% less” for +0.5% and −0.9%. See C1. |
| Price recorded and changed rate refused | **PASS** for current writers | `bench.ts:252–269,280–292,360–382`. `bench.test.ts:217–235` checks a 100/10 unknown-model chat costs $0.000260, the ledger flag is true, the saved header is 2, changing to 1 throws the configuration error and the file stays byte-for-byte unchanged. Lines 282–295 check that a full bench preserves zero in memory and on disk. |
| Paired cost suppressed with a configured rate | **PASS** for explicit headers | `bench.ts:350–357` nulls both cost medians whenever the header is non-null, even if all models have table prices. `bench.test.ts:237–244` checks one pair, one priced run per mode, both medians null and HTML cost `n/a`. The pair itself remains available. Lines 204–215 also check staggered price coverage. |
| An assumed price can never appear as savings | **FAIL** for older files | `bench.ts:95–110` treats an absent field as explicit null. `bench.test.ts:150–174` asserts that default on an unmetered example, then replaces the old successful record. It never checks a fully metered old pair. See T1. |
| No trace or baggage headers on the model fetch | **PASS** | `telemetry/egress.test.ts:9–48` starts a fresh child, installs the fetch stub before importing bench, runs v0 and asserts completion, one turn and exactly one request with both header checks false. The parent checks exit 0. `bench.ts:156–162,173–188` calls real `chatComplete` at `model/client.ts:47–72`. `telemetry/instrument.ts:11–20` sets an empty propagation list. The test uses no real DSN. |
| README field template and cache scope | **PASS** | `README.md:95,104–121` limits caching to reads and uses placeholders. The literal storm zero agrees with `audit/detect.ts:218–228`. `audit/detect.test.ts:148–169,272–290` checks the zero, duration and coverage strings. `agent/loop.test.ts:112–153` checks the actual reference. The three example ID slots are placeholders. The shipped checkout storm has two. |
| README rejection and loop descriptions | **FAIL** as general statements | `README.md:96,128,188–190` conflates model validation with injection and gives conflicting descriptions of time. `agent/loop.test.ts:298–348` checks the injected case only. `audit/detect.test.ts:148–169,242–254` explicitly expects 2,500 ms for a storm and one intervening chat for a failed loop. See C3–C4. |
| README honest notes | **PASS** for inclusion | `README.md:177–184,191–195` marks the spike capture external, describes the anonymous endpoint limit and disclaims receipt. No offline test proves the endpoint limit or spike. The row description and screenshot status still need C5 and C7. |
| Demo setup, conditional cues and literal fallback | **PASS** | `DEMO.md:7–25` sets endpoint, model, key and DSN and explicitly allows skipping absent observations. `bench.test.ts:124–130,204–215,237–244` checks `n/a` with no pair, incomplete pricing and an assumed rate. The explanation of that label still needs C6. |
| Demo drops the receipt claim | **FAIL** | The cue changed at `DEMO.md:70–72`, but lines 89–91 still say “reads what Sentry received.” `bench.test.ts:17–23,40–49` gets `sent: true` without any DSN. See C5. |
| Submission describes the injected failure | **PASS** for counts and instruction | `SUBMISSION.md:94–96,125–126` describes five local rejection spans versus one plus an instruction. `agent/loop.test.ts:323–345` checks the failed ID, counts, flags and instruction in a subsequent request. That request is conditional. See C3. |
| Submission limits the comparison to requested model and initial prompt | **FAIL** | `SUBMISSION.md:26` still says “Same fixtures, same model, same prompt”. `agent/loop.test.ts:418–420` checks different requested and returned names. See C2. |

No test compares the prose to application output. Document verdicts use the cited code and test assertions directly.

## Original defects and earlier follow-ups

Numbering follows `docs/audit-prompt-2.md:11–16`. Each row reports what the tests establish locally.

| Item | Verdict | Evidence |
|---|---|---|
| 1. Cache payload and count | **PASS** | `agent/loop.ts:225–246,401–406`, `audit/detect.ts:42–45,189,363–366`. `agent/loop.test.ts:112–153` finds one execution, one hit, the c1 source, a shorter c2 reference, one retained original and one audited hit. The retained payload still incurs one resend. `audit/detect.test.ts:126–146` checks both boolean and string hits. |
| 2. Overlap and absent deliveries | **PASS** | `audit/detect.ts:184–210,213–245,248–274,277–308`. `audit/detect.test.ts:59–84,256–270` charges three delivered duplicates, zero undelivered copies and four extra originals for 700 total. Three failures followed by one successful delivery give a storm and a loop with zero waste. |
| 3. Tool backoff | **PASS** | `agent/modes.ts:7–16,23–32`, `agent/loop.ts:251–271`. `agent/loop.test.ts:232–264` checks ordered errors and attempts, v1 success or exhaustion on two, a gap of at least 450 ms, and v0 success on five with four injected failures. The configured wait is 500 ms. |
| 4. Injected malformed batch | **PASS** | `agent/tools.ts:65–71`, `agent/loop.ts:200–218,383–410`. `agent/loop.test.ts:298–348` puts a write first, finds only c2 rejection spans and checks the explicit c2 correction in v1 only. Lines 75–83 check a fenced reply and invalid second sibling. |
| 5. Shared endpoint retry loop | **PASS** | `index.ts:81–90` and `bench.ts:173–188` both reach `agent/loop.ts:305–309,342–355`. `agent/loop.test.ts:350–376` simulates two 500s then success, checks attempts 1–3 on turn one, two retries, missing coverage on failures and 100 input on success. One invocation permits at most one fetch. |
| 6. Trace, benchmark and publication claims | **FAIL** | Provider mapping, redaction, flush and pooling pass. `agent/loop.test.ts:378–433` checks four providers, alias versus reply, 40/8 usage, conversation, tool fields and parent. `bench.test.ts:40–109,175–190` checks client closure, independent completion and flush, pooled p95 of 10 ms for twenty 10s and one 90, five redactions in JSON and HTML, and matched example IDs. See T1–C7 for the remaining gaps. |
| A. Failed read before success | **PASS** | `agent/loop.ts:273–278`, `audit/detect.ts:161–196`. `agent/loop.test.ts:266–296` checks c1 fails twice, c2 fails then succeeds, delivery only on turn three, no duplicate and zero waste. `audit/detect.test.ts:86–89` excludes a failed repeat after success. |
| B. Exact result once per responding turn | **PASS** | `audit/detect.ts:90–99,109–158`. `audit/detect.test.ts:106–124,171–240` excludes unresponded, malformed, ambiguous and bare-ID matches, deduplicates a responding turn and charges one full reference resend. My in-memory checks returned 0 for failure alone, 3 with success, 3 for two responses on turn three, 0 for bare c1 and 11 for a repeated full reference. |
| C. Printed coverage | **PASS** | `audit/report.ts:15–55`. `audit/detect.test.ts:272–290` checks 300 input from 3/3 and 0%, then 3/4, 15 output, $0.000100 for 1/4 and share `n/a`. Unknown-model published cost is unavailable. A separate immediate-final check with 100/10 and no tools gave no findings, zero waste and 0%. |
| D. Assumption units and span | **PASS** | `telemetry/cost.ts:14–25`, `telemetry/spans.ts:167–181`. `telemetry/cost.test.ts:4–23` checks 1.25/3.75 per million, $5 for a million of each, table precedence and null when unset. `bench.test.ts:217–223` checks the emitted flag. |
| E. Common pairs and configuration | **PASS** for the specified model, endpoint and temperature checks | `bench.ts:260–277,296–357`, `index.ts:137–149`, `demo/build.ts:91–124`. `bench.test.ts:79–148,182–215` checks one pair at 120/60 despite the overall v0 median of 100, duplicate suppression, missing comparisons, and unchanged file after model, same-host path and temperature mismatches. T1 covers the later price requirement. |
| F. Deadline and failed turns | **PASS** | `bench.ts:165–205,219`. `bench.test.ts:255–295` stalls fetch two under a 150 ms deadline. It checks two v0 chats and turns, an aborted failure and a completed v1. Line 55 checks one turn after 401. |
| Writes excluded | **PASS** | `telemetry/spans.ts:194–206`, `audit/detect.ts:51–56,189,253`. `audit/detect.test.ts:91–104` checks identical timeline writes with false or missing markers and repeated “ok” yield no findings or charge. `agent/loop.test.ts:427–431` asserts an emitted read is true. |
| Failure guard and budgets | **PASS** | `agent/loop.ts:323–333,356–367,412–425`. `agent/loop.test.ts:156–230` runs the real loop, checks the partial answer, root count and 4 versus 25 failed attempts for two versus five failed calls. One turn or 99 input stops after one 100-input chat with the matching reason. |
| CLI and setup | **PASS** | `package.json:14–18`, `index.ts:154–180,207–209` route `cell` to one run and merge. `.env.example:4–9` warns about prompt size. The merge is tested at `bench.test.ts:124–148`. Routing was inspected. `spec.md:3` and `DESIGN.md:3` identify design targets. |

## Remaining corrections and score impact

Each deduction is charged once across all occurrences. R, S and D below mean `README.md`, `SUBMISSION.md` and `DEMO.md`.

### Meaningful use of Sentry Agent Tracing · −3

**T1 · −2. Preserve unknown price provenance.** The previous writer could save fully metered, assumed costs without a header field. See `b202a94:src/bench.test.ts:31–52,175–187`, which even expects an assumed saving. I passed a synthetic old-format pair with identical 100/10 usage, one priced chat each and costs $0.000260 and $0.000130 through today's `ResultsSchema.parse`. With the field absent it returned one pair and both dollar amounts. With the field set to 2 it returned two null medians. `demo/build.ts:104–112` would display **$0.00013 less** in the first case. With the environment unset, `bench.ts:255–266` also accepts the missing field as matching null. Require an explicit number or null for comparisons and resume. Reject older files with a rerun message, or keep their usage while suppressing cost and refusing merges. Test a fully metered older pair.

**T2 · −1. Qualify span fields at R76–84 and S53–70.** Scope common fields to the three manual AI spans. Root output, turns and stop require a returned outcome. Response fields require a reply, usage requires reported counts, and cost requires pricing. A chat can abort while pacing before fetch. The first retry is attempt 2 and another can be 3. Hits and local rejections also create tool spans. Thrown attempts have error status without a result. See `telemetry/spans.ts:75–86,107–118,144–182,209–219`, `agent/loop.ts:317–325,342–355` and `model/client.ts:63–72`.

### Clarity · −7

| Deduction | Smallest correction |
|---|---|
| **C1 · −1** Percentage threshold | At `demo/build.ts:30–31` compare the absolute percentage with 1 before rounding. Add ±0.5% and ±0.9% to `bench.test.ts:193–202`. Preserve direction and the equality branch. |
| **C2 · −1** Scope and outcomes | R3–10,50, S17–29, D31,39–40 and `demo/build.ts:188` should say the agent attempts synthetic triage and estimates repeated input from local spans. Compare fixed policies on the same fixtures, requested model and starting prompt. Later history and returned models can differ. Remove “most agent demos” and guaranteed savings or diagnosis. `bench.ts:136–140,164–205,234` chooses policy before audit and scores substrings. `bench.test.ts:31–49` accepts “done”. Only the four fixture tools are local. |
| **C3 · −1** Validation, cache and concurrency | R59–67,95–98, S94–96,104–106,125–127 and D78–82 should call JSON the requested format, restrict batch protection to validation, and describe cache hits after successful reads. Original payloads remain in history. Both modes request correction for ordinary argument errors. The first matching injection produces five v0 spans for the same rejection with distinct attempt numbers, or one v1 rejection with an appended instruction, visible if another chat runs. The prompt asks for one call. v1 dispatches any valid batch together, including writes. Verify overlap from timestamps. See `agent/loop.ts:37–50,93–116,158,225–246,323–333,369–410`. |
| **C4 · −1** Counts, timing and limits | R97–100,128,143,188–190, S90–93,107 and D54–56,81 should distinguish five/two failed logical calls from up to five/two tool attempts, with a configured 500 ms v1 wait. For the shipped 429s, errors are on 1–3, success on 4, and only 2–3 form the v0 storm. A storm reports failed retries and elapsed ms. A failed loop reports failures and intervening chats. Both add zero. A final error summary can reach the model. v0 also has protocol stops and timeouts. The 300,000 ms bench deadline covers agent work, excluding setup, flush and file processing. See `agent/loop.ts:251–278,369–377,401–425`, `audit/detect.ts:213–245,277–308`, `index.ts:87`, `bench.ts:155–205`. |
| **C5 · −1** Ledger and receipt | R104–105,193–195 and D70–72,89–91 should say the SDK transport writes one reserialized envelope per row, potentially containing many spans. The audit normalizes and deduplicates them. Show matching remote IDs separately to establish receipt. Remove “on screen” for the narration, which the formatter never prints. See `telemetry/ledger.ts:17–44,105–128,131–171` and `audit/report.ts:35–61`. |
| **C6 · −1** Prices, unavailable metrics and comparison totals | R86–89,141,149–151, S71–73,77–78,110–113 and D23–25,33–37 should distinguish flagged chat costs from plain `run` JSON, list the assumed rate in merge checks and describe the CLI waste rate as resolved at audit time only for a common rate. Replace absolute savings guarantees with estimated repeated text. The top cards show input and cost changes, wall medians and failed-tool totals across eligible pairs. The first pair supplies only the example traces. A nonzero change from zero input can give `n/a` even with a pair. Paired cost is unavailable for incomplete coverage or any configured assumption. Replace `N → M` with `<n> → <n>`. See `index.ts:104–110,189–197`, `bench.ts:316–357`, `demo/build.ts:26–31,95–112,191–199`. |
| **C7 · −1** External claims and draft status | R29–41,71–72,137,145–147,177–192, S9–13,28–36,44–51,66–70,80–82,98–99,117–127. Move endpoint/model setup before the quickstart. Require a compatible text completion response as in `model/client.ts:15–31,89–103`. Label plan availability, anonymous limits, the prior auto-instrumentation experiment and spike as external observations. Remove the claim that the spike already supplies a submission screenshot. Make dashboard title, replay and widget behavior conditional on captures. The warning proves only missing injection. Fenced calls can serialize as text (`telemetry/spans.ts:31–54`). Say the post **will** cite two run IDs, add markers for them, and distinguish benchmark values from separately supplied links and captures. |

### Numeric cross-check

I found no unmarked hosted measurement. The unsupported fixed counts, ambiguous attempt indices and unmarked demo fields are covered above. One further size clarification is included in C4. R56, S87–89 and D57–59 should say **roughly 3.2–4.4 KB for the large books**. In the API example the first db book call is rejected and a subsequent read is needed. I measured the following UTF-8 sizes using `systemPrompt` and decoded fixtures.

| Fixture | System prompt bytes | Largest book bytes | Fault source |
|---|---:|---:|---|
| API | 1,531 | 4,440 | `fixtures/api-db-pool.json:30,34–35` |
| Checkout | 1,541 | 3,184 | `fixtures/checkout-429.json:31,35–36` |
| Search | 1,541 | 3,413 | `fixtures/search-index.json:102,105–117` |

The 62% at 09:41 UTC is the checkout prompt (`fixtures/checkout-429.json:3`). The 40% test is inclusive and the estimate rounds character count divided by four upward (`audit/detect.ts:20–25,248–262`). Tool, fixture and detector counts match `agent/tools.ts:6`, `fixtures/index.ts:99–103` and `audit/detect.ts:311–318`. Versions, three default repetitions, 0.2 temperature, zero spacing, eight turns and 60,000 reported input match `package.json:22,32`, `index.ts:22–31,124–134`, `model/client.ts:113–115` and `agent/modes.ts:29–30`. Cue times, recording resolution, identifiers, list numbers and command arguments are instructions or labels. They make no performance claim.

## External evidence still needed · 0 points deducted

1. **Hosted benchmark.** Configure the four private settings in `DEMO.md:8–11`. Preserve any existing results before `bun run bench --reps 3`, which replaces the file. Capture the 18 scheduled cells, actual paired sample, completion, flush, usage, price coverage, returned models and reviewed answers. Fill `⟦REPS⟧` and `⟦PERF⟧` from those results.
2. **Full agent traces and screenshots.** Save `bun run audit --run "$V0_RUN_ID"` and `bun run audit --run "$V1_RUN_ID"` for the same fixture and repetition. Link the remote traces and match span IDs. Capture the overview, Models, Tools, v0 Conversations and AI waterfall requested at `SUBMISSION.md:117–119`. Show only faults, costs and improvements observed. Keep any spike capture separate.
3. **Demo and repository URLs.** Run `bun run demo` with the reviewed results and matching ledgers. Review the HTML for private data, publish and verify signed-out access. Supply `⟦DEMO_LINK⟧` and `⟦REPO_LINK⟧` for the audited revision.
4. **Video.** Record the same pair with the terminal and remote trace together. Follow the three-minute, 1280×720 recording cues at `DEMO.md:1,87–91` and supply a public link if using video.

## Substance score

Equal thirds follow `AUDIT1.md:88–96`. The score assumes later delivery of screenshots and a working demo.

| Criterion | Score / 33⅓ | Basis |
|---|---:|---|
| Meaningful use of Sentry Agent Tracing | 30⅓ | Real per-attempt spans, linked conversations and tested egress. T1–T2 cost 3. |
| How clearly the traces are explained | 26⅓ | Coverage and paired examples are useful. C1–C7 cost 7. |
| Originality and creativity | 33⅓ | Auditing the SDK transport, verifying delivered copies and comparing cache references on matched runs form a distinctive, working demonstration. |
| **Total** | **90/100** | **FAIL** on the required agreement checks. |

Only `AUDIT5.md` was added. Hosted behavior, receipt, publication and video were outside this offline check. Older results can still turn an assumed rate difference into apparent savings.
