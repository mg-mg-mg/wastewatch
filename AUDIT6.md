# WasteWatch independent audit, round 6

**PASS · 100/100 for the requested scope at `719bc483bd184ffeb909b7b272b7c2232e363d16`.**

All six original defects, A–F and the round 3–5 findings are closed. I found no remaining contradiction or unsupported numerical claim in the three publication documents. The hosted benchmark, full remote traces and screenshots, public links and video still need external evidence. This verdict covers local behavior and the accuracy of the draft.

## Verification

HEAD was `c946bae`. The only change from the requested revision was the addition of `docs/audit-prompt-6.md`. I checked both fix commits against their parents, read all five test files and compared the three documents with the implementation. I used `PATH=/workspace/.tools/bin:$PATH GOMAXPROCS=1 GOGC=30` for the gates. Additional read-only checks used decoded fixtures, synthetic records, scripted replies, a fetch stub and an in-memory Sentry transport. No network or browser was used.

| Check | Result |
|---|---|
| `bun test` | **PASS**. Bun 1.4.5 ran 43 tests across five files, 354 expectations, zero failures in 7.66 s. The SDK warned of missing diagnostics-channel injection. |
| `bun run typecheck` | **PASS**. Exit 0 without diagnostics on retry. |
| `bun run lint` | **PASS**. Exit 0 without diagnostics on retry. Both Go-based checks initially hit the OS thread limit (`newosproc`, errno 11). They passed separately with the same settings. |
| `bun run fmt:check` | **PASS**. Exit 0, all 23 files formatted. |
| Repository state | **PASS**. Clean before the audit and after the gates. Only `?? AUDIT6.md` after writing. `git ls-files -- bench/results.json runs/ demo/index.html` returned no paths. All three match `.gitignore:7–9`. A tracked-file credential pattern check found only setup placeholders. |

Source, test and fixture paths below are relative to `src/`. R, S and D refer to `README.md`, `SUBMISSION.md` and `DEMO.md`. Tests exercise behavior and selected HTML strings. I checked prose directly against the cited branches and distinguished my replays from repository assertions.

## Changes since round 5

### What the intermediate commit actually established

These judgments refer only to `068a548`. The next table scores the audited revision.

| Claim about `068a548` | Verdict | Evidence in that commit |
|---|---|---|
| C1 threshold and direction | **PASS** | `demo/build.ts:26–32` compares the raw magnitude with 1 and preserves equality and direction. |
| C1 all six signed sub-percent cases already tested | **FAIL** at this commit | `bench.test.ts:195–208` checks ±0.1%, +0.5% and −0.9% against 1,000. The cases −0.5% and +0.9% arrived in `719bc48`. |
| T1 optional field and retained usage | **PASS** | `bench.ts:95–111` leaves the missing field undefined and parses the runs. `bench.test.ts:150–176` checks undefined and a legacy record lacking usage coverage. |
| T1 suppression of legacy costs | **FAIL** at this commit | `bench.ts:319,336,356–359` defaults undefined to null, so a fully priced pair can still show dollars. Lines 266–269 allow a merge. `bench.test.ts:170–177` checks a null fallback when no pair exists and then merges. |
| Four document edits | **PASS** for presence | R96,128–131,188–190 revised the rejection and loop descriptions, S26–27 scoped the comparison, and D89–91 changed the receipt cue. The final distinctions are verified under C2–C5 below. |

### Closing checks at `719bc48`

| Item | Verdict | Implementation and evidence |
|---|---|---|
| C1 percentage | **PASS** | `demo/build.ts:26–32,102–104`. `bench.test.ts:275–295` rebuilds HTML against 1,000 and checks both directions at 0.1%, 0.5%, 0.9%, 1% and 10%, equality as `unchanged`, and zero to positive as `n/a`. |
| T1 legacy reader | **PASS** | `bench.ts:95–111,319–336,353–360` recomputes summaries, preserving missing versus explicit null. `bench.test.ts:14–66` omits the field from JSON with two 100/10 runs, each with one priced chat, costing $0.000260 and $0.000130. It checks both raw records, one pair, retained usage and priced counts, all four cost medians null, unchanged input and `n/a` in both cost card and table. |
| T1 legacy merge refusal | **PASS** | `bench.ts:252–274,294–296` throws “Benchmark has no recorded price assumption. Delete bench/results.json and rerun the benchmark.” before configuration comparison or writing. `bench.test.ts:67–74` checks the rerun fragment and exact saved text after each refusal, first unset and then at 2. The full message is verified in source. |
| T1 explicit rates and configuration | **PASS** | R179–184, S44–48, D27–30 agree with `bench.ts:15–22,264–295,363–385` and `index.ts:154–180`. `bench.test.ts:207–223,251–273,310–337,387–388` checks model, same-host path, temperature and rate changes preserve the file, null allows a priced pair, 2 suppresses paired cost, and zero persists. My parser replay with missing, null, 0 and 2 retained one pair each. Only null allowed paired dollars. Only missing suppressed the separate mode cost medians as well. |
| T2 root and children | **PASS** | R82–95, S59–77 match `telemetry/spans.ts:75–118,124–166,188–219` and `agent/loop.ts:317–321`. `agent/loop.test.ts:378–433` checks the incident, four provider mappings, requested alias versus response, 40/8 usage, conversation ID, instructions, tool definition, read flag, result and parent. My replay checked shared fields on all three types. A thrown 401 left the root without output, turns or stop. A returned final had all three. |
| T2 attempts and coverage | **PASS** | `model/client.ts:63–72,118–124`, `telemetry/spans.ts:144–182,209–219`. `agent/loop.test.ts:350–376` checks attempts 1–3 on one turn, two 500 errors missing response, usage and price, and 100 input on success. Lines 112–153 and 298–348 check hit and rejection spans. My pacing replay produced two chat spans and one stub fetch. The aborted chat had error status and no output. Unmetered and unpriced replies flagged `usage,price` and `price` respectively. Thrown 429 attempts lacked results. |
| C2 scope and outcomes | **PASS** | R3–8,189–193, S16–27, D36–49. `bench.ts:136–140,164–188,205–217,234` selects policy before auditing and scores normalized substrings. `agent/loop.ts:310–315` starts both modes with the same fixture prompt. `bench.test.ts:102–121` accepts “done” as complete. `agent/loop.test.ts:418–420` checks distinct requested and returned names. No guaranteed diagnosis or saving remains. |
| C3 validation, cache and dispatch | **PASS** | R65–78,106–115, S124–135, D51–53,98–108. `agent/loop.ts:37–50,84–116,152–161,225–259,369–410` requests one call, allows batches, validates before dispatch, and uses serial execution or `Promise.all` including writes. `agent/loop.test.ts:75–89,112–153,298–348` checks a fenced object, bad second sibling, tool catalogue, retained original, reference and skipped write. My replay got a correction in both modes for `args: {}`. Omitting the entire `args` field instead fails the batch shape and v0 stops on protocol. A valid mixed batch emitted a write marked false and v1 reused the matching read. Overlap requires timestamps. |
| C4 counts, timing and limits | **PASS** | R107–118,155–164,177, S112–118,132–139, D61–63,78–81,101–112. `agent/modes.ts:7–32` and `agent/loop.ts:200–218,251–278,323–333,356–377,412–425` separate logical failures from attempts. `audit/detect.test.ts:148–169,242–270` isolates retries 2–3, checks 2,500 ms in a synthetic storm, one intervening chat in a separate loop and zero charges. `index.ts:87` sets 180,000 ms. `bench.ts:155–205` starts the default 300,000 ms deadline after setup and measures wall time before flush and ledger reading. Guard and deadline tests appear below. |
| C5 ledger and receipt | **PASS** | R122–125,224–229, S21–23,55–57, D88–92,116–117 agree with `telemetry/ledger.ts:17–44,105–128,131–171`. Each row holds one reserialized envelope. The reader normalizes spans and keeps the first per trace/span ID. I captured nine spans in one envelope. `bench.test.ts:88–95,111–141` gets a successful flush without a DSN and a completed run with forced false flush. Remote receipt requires matching remote IDs. |
| C6 price labels and unavailable values | **PASS** | R97–100,142–153,200–203, S77–84,98–100, D25–30,83–86. `audit/detect.ts:348–378` and `index.ts:93–110` sum available costs without an assumption flag in run JSON. `audit/report.ts:23–51` filters calculated cost by table membership. `index.ts:189–197` resolves the common input rate at audit time, using the fallback when no model returned. HTML examples pass no rate. `bench.test.ts:294–337` checks zero baseline, staggered pricing, the assumed flag, and unavailable comparisons. |
| C6 demo copy and aggregation | **PASS** | R195–203, S90–100, D19–42. `demo/build.ts:92–125,133–147,155,190–212` labels synthetic triage, uses all pairs for input and cost changes, wall medians and failed-span totals, and selects the first pair for examples. The footer identifies the requested model, rounding and cost conditions. `bench.test.ts:198–205,254–273` checks no-pair fallback, heading, flush and failure labels, sample sizes, first-pair text, 50% less, $0.00012 less and only the matched IDs. My two-pair replay excluded an unmatched run and returned lower-middle inputs 90/100 and failed-span totals 5/1. |
| C7 setup, draft and external claims | **PASS** | R16–51,218–229, S3–12,31–57,88–104,141–154, D5–23,46–49,57–63,114–117. The request and response requirements match `model/client.ts:15–31,47–72,89–103`. `bench.test.ts:102–121,143–145` checks successful replies with and without usage. My fenced call ran and serialized as text, as allowed by `telemetry/spans.ts:31–54`. Prior endpoint, plan, instrumentation and spike observations are identified as external. No local test proves dashboard behavior. |

## Original defects and follow-ups

Numbering follows `docs/audit-prompt-2.md:11–16` and `docs/audit-prompt-3.md:11–16`.

| Item | Verdict | Code and actual assertions |
|---|---|---|
| 1. Cache hit and payload | **PASS** | `agent/loop.ts:225–246,401–406`, `audit/detect.ts:42–45,189,363–366`. `agent/loop.test.ts:112–153` finds one execution and one hit, a shorter c2 reference to c1, one original in history and one audited hit. The retained original still incurs a resend. `audit/detect.test.ts:126–146` counts boolean and legacy string hits. |
| 2. Double counting and absent delivery | **PASS** | `audit/detect.ts:184–210,218–228,248–267,298–306`. `audit/detect.test.ts:59–84,256–270` charges three delivered copies of one repeat, zero for an undelivered repeat and four extra original deliveries, totaling 700. Three failures and one successful delivery yield both failure findings and zero estimated waste. |
| 3. 429 backoff | **PASS** | `agent/modes.ts:15–16,31–32`, `agent/loop.ts:251–271`. `agent/loop.test.ts:232–264` checks numbered attempts, v1 recovery or exhaustion on attempt two and a gap of at least 450 ms for the configured 500 ms wait. Four injected failures yield v0 success on five. |
| 4. Injected repair | **PASS** | `agent/tools.ts:65–71`, `agent/loop.ts:200–218,383–410`. `agent/loop.test.ts:298–348` puts a write first, finds only c2 rejections, five versus one, and checks the repair flag and next request's explicit c2 instruction only in v1. My one-turn replay set the flag with no subsequent chat. |
| 5. Shared model retries | **PASS** | `index.ts:81–90` and `bench.ts:173–188` share `agent/loop.ts:305–309,342–355`. The two simulated 500s in `agent/loop.test.ts:350–376` produce three chat spans, one turn and two retries. Each invocation has at most one fetch. |
| 6. Trace, benchmark and publication claims | **PASS** | T1–T2 and C1–C7 above cover the document fixes. `bench.ts:15–22,56–64,197–232,319–346` separates flush, completion, wall median and pooled chat p95. `bench.test.ts:111–195,225–273` checks previous-client closure, 401 with successful flush, final with failed flush, pooled p95 of 10 ms for twenty 10s and one 90, five sentinel strings absent from saved JSON and HTML, and matched examples. |
| A. Failed read before success | **PASS** | `agent/loop.ts:273–278`, `audit/detect.ts:161–196`. `agent/loop.test.ts:266–296` checks two c1 failures, c2 failure then success, delivery only on turn three, no duplicate and zero waste. `audit/detect.test.ts:86–89` excludes a failed repeat after success. |
| B. Exact result once per responding turn | **PASS** | `audit/detect.ts:90–99,109–158`. `audit/detect.test.ts:106–124,171–240` excludes input without response, flat, malformed, ambiguous and bare-ID evidence, deduplicates a turn and charges a repeated full reference once. My replays gave 0 for an unanswered attempt, 3 for “log lines” on success, still 3 with two responses on the same turn, 0 for the bare ID and 11 for the full reference. |
| C. Separate reporting | **PASS** | `audit/report.ts:15–61`. `audit/detect.test.ts:272–290` checks 300 input from 3/3 with 0% share, then 3/4 with 15 output, $0.000100 for 1/4 and share `n/a`. An unknown model gives calculated cost `n/a`. My immediate v0 final with 100/10 had no findings, zero waste and 0% share. |
| D. Assumption units | **PASS** | `telemetry/cost.ts:14–25`, `telemetry/spans.ts:167–181`. `telemetry/cost.test.ts:4–23` checks rates of 1.25/3.75 per million, $5 for a million of each, table precedence and null when unset. `bench.test.ts:310–316` checks $0.000260 and the emitted flag at 2. |
| E. Comparable pairs and merge | **PASS** | `bench.ts:252–295,299–360`, `index.ts:137–149`, `demo/build.ts:92–125`. `bench.test.ts:150–223,297–308` checks one 120/60 pair despite the overall v0 median of 100, duplicate suppression, no unmatched delta, refusal of conflicting headers and no cost with staggered pricing. T1 covers missing and changed rates. |
| F. Stalled cell and attempted turns | **PASS** | `bench.ts:165–205,219,363–372`. `bench.test.ts:348–388` stalls the second fetch under a 150 ms deadline. The aborted v0 record retains two turns and chats, then v1 completes. Line 126 checks one turn on 401. |
| Round 3 write exclusion | **PASS** | `telemetry/spans.ts:194–206`, `audit/detect.ts:51–56,189,253`. `audit/detect.test.ts:91–104` gets zero findings and waste for repeated timeline writes with false or absent read markers. `agent/loop.test.ts:427–431` checks a true read marker. |
| Guard and budgets | **PASS** | `agent/loop.ts:323–333,356–367,412–425`. `agent/loop.test.ts:156–230` exercises the actual loop, checks partial answers, root counts of two/five failed calls and four/25 failed attempts. A one-turn cap and a 99-token threshold each stop after one 100-input chat with the corresponding reason. My default-policy replay accepted 60,000 and stopped at 60,001. |
| Egress regression | **PASS** | `telemetry/instrument.ts:11–20` disables propagation. `telemetry/egress.test.ts:9–48` installs a fetch stub before importing the SDK path in a fresh process, runs one completed turn through `chatComplete` and requires exactly one request without either `sentry-trace` or `baggage`. The parent checks exit 0. |

**Round 3 is closed** by B, E, write exclusion, guard and budget coverage, and egress. The `cell` script exists at `package.json:14–18` and reaches `index.ts:154–180,207–209` by inspection. `.env.example:4–9` warns about prompt size. `DESIGN.md:3` and `spec.md:3` identify design targets. **Round 4 is closed** by the direction, price, egress and document checks. **Round 5 is closed** by T1–T2 and C1–C7. The earlier untracked prompt condition is also gone.

## Document and number cross-check

**PASS. No remaining corrections to R, S or D.** I reread each document. The following are local reproductions, with no hosted measurements inferred.

| Fixture | System prompt, UTF-8 bytes | Largest runbook, UTF-8 bytes | Source |
|---|---:|---:|---|
| API | 1,531 | 4,440 (db) | `fixtures/api-db-pool.json:30,34–35` |
| Checkout | 1,541 | 3,184 (payment) | `fixtures/checkout-429.json:3,31,35–36` |
| Search | 1,541 | 3,413 (indexer) | `fixtures/search-index.json:102,105–117` |

- I measured `systemPrompt` and decoded books using `agent/loop.ts:142–161` and `fixtures/index.ts:16–21,99–103`. Each has one large book, consistent with roughly 1.5 KB and 3.2–4.4 KB. Checkout's 62% at 09:41 UTC is incident text. My API replay rejected the first matching db read with attempts 1–5 in v0 and one rejection in v1. The next valid read returned 4,440 characters.
- Both shipped rate limits gave three 429s then success on v0 attempt four (`agent/tools.ts:90–95`). I reproduced R122–139 with two checkout payment searches for “429” then a final, using scripted 200/10 usage per reply. The first two findings were a 46-token duplicate and a zero-token storm covering retries 2–3. A zero-token failed loop followed. The formatter prints at most four IDs per finding (`audit/report.ts:57–61`).
- `audit/detect.ts:20–25,248–262` rounds upward and includes equality. `audit/detect.test.ts:54–57,171–185` checks divisible lengths and a 50% example. I separately repeated a five-character result. It counted two tokens at 2/5 input and none at 2/6. With no chats the share was `n/a`, with fully reported zero input it was 0%.
- Versions match `package.json:22,32`. Four local tools and four detectors match `agent/tools.ts:6,100–142` and `audit/detect.ts:311–318`. The three manual spans are covered under T2. Default endpoint, model, temperature 0.2, zero spacing and three repetitions match `index.ts:22–31,124–134` and `model/client.ts:113–123`. Three fixtures × two modes × three repetitions schedules 18 cells (`bench.ts:363–372`). The lower middle median follows `bench.ts:125–134`. Cue times, recording dimensions, list numbers, identifiers and command arguments are instructions or labels. R's field template and S's draft markers contain no unmarked performance result.

## External evidence still required

1. **Hosted benchmark.** Configure the endpoint, requested model, required credentials and project DSN per R18–38. Back up prior results before `bun run bench --reps 3`. Review scheduled versus recorded cells, completion, flush, metering, pricing, pairs, returned models in the ledgers, matched facts and answers. Populate `⟦REPS⟧`, `⟦PERF⟧`, `⟦V0_RUN_ID⟧` and `⟦V1_RUN_ID⟧` from the reviewed results.
2. **Full Sentry runs.** Save `bun run audit --run "$V0_RUN_ID"` and `bun run audit --run "$V1_RUN_ID"` for the first eligible pair. Match local trace and span IDs remotely. Supply `⟦V0_TRACE_LINK⟧`, `⟦V1_TRACE_LINK⟧` and `⟦SCREENSHOTS⟧` with the overview, Models, Tools, v0 Conversations and AI waterfall where available (S102–104,141–154). The earlier spike cannot establish receipt for these runs.
3. **Public demo and source.** Build with `bun run demo` using the reviewed results and matching ledgers. Check the HTML for private data, publish and verify signed-out access to `⟦DEMO_LINK⟧` and `⟦REPO_LINK⟧` for the reviewed revision.
4. **Video.** Record the same pair using D1,32–117, three minutes at 1280×720. Show terminal and remote IDs together, caption silent footage and supply the video link.

## Substance score

Equal thirds follow `AUDIT1.md:88–96`, assuming the screenshots and working demo are supplied later. The two superseded historical discrepancies and outstanding external evidence cost zero points.

| Criterion | Score / 33⅓ | Basis |
|---|---:|---|
| Meaningful use of Sentry Agent Tracing | 33⅓ | Per-attempt spans, linked conversations, conditional coverage and price provenance are verifiable locally. |
| How clearly the traces are explained | 33⅓ | The documents distinguish attempts, logical calls, delivery, receipt and aggregate comparisons. The example is reproducible. |
| Originality and creativity | 33⅓ | The audit connects exact repeated results to responding turns and matched policy runs using the SDK's own envelopes. |
| **Total** | **100/100** | **PASS** for the specified closing checks. |

Only `AUDIT6.md` was added. Hosted performance, remote delivery and publication remain unverified.
