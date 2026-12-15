# WasteWatch — Sentry Agent Tracing Challenge 출품 스펙

> **설계 목표 문서다.** 여기 적힌 비율·훅·소요 시간은 설계할 때의 목표이고 측정값이 아니다. 실제 수치는 `bench/results.json`에서만 인용한다. 구현과 어긋난 항목은 `docs/fix-report-1.md`와 `AUDIT2.md`가 기록한다.

- 대회: Sentry Agent Tracing Challenge (Sentry · DEV Community) · 마감 **2026-12-28 16:59 KST** · 3명 × $1,000
- 심사: ① Sentry Agent Tracing의 의미 있는 사용 ② 트레이스 설명의 명확성 ③ 독창성·창의성 (동점 시 DEV 포스트 반응 수)
- 필수 5종: 실트레이스(모델 콜·도구 콜·토큰) / 트레이스로 성능·디버깅 설명 / Sentry 스크린샷 / 데모(영상 또는 작동 링크) / (로그인 필요 시) 테스트 자격증명. 보너스: Conversations·깨진 도구 호출·낭비 토큰 사례
- 규정: 기간(2026-12-09 PST) 이후 **새로 개발**해야 한다. 영어 포스트만 상금 대상. AI 사용 허용.

---

## 1. 아이디어 게이트 ① — 3안 비교

| 안 | 내용 | 기대 순가치 | 차별화 | MG 손 소요 | 판정 |
|---|---|---|---|---|---|
| **A. WasteWatch (채택)** | 로그 트리아지 에이전트가 매 실행 뒤 **자기가 보낸 Sentry 스팬 봉투를 다시 읽어** 낭비 패턴(중복 도구 호출·재시도 폭주·컨텍스트 비대)을 찾아내고, 그 지적을 다음 버전에 반영. 같은 장애 픽스처로 v0(순진) vs v1(하드닝)을 실측 비교 | 높음 — "무엇이 잘못됐고 어떻게 고쳤나"라는 심사 프롬프트에 트레이스 수치로 정면 대응 | **트레이스를 사람이 읽는 대시보드가 아니라 에이전트의 피드백 신호로 되먹임** (Sentry를 계측 도구가 아니라 루프의 일부로 씀) | 포스트 게시 5분 | **채택** |
| B. 다중 에이전트 토론 + 예산 가드 | 3개 에이전트가 토론하고 예산 초과 시 스팬 근거로 라우팅 변경 | 중간 — 토큰 비용이 커 실측이 흔들리고, 결론이 추상적 | 높음 | 5분 | 버림 — 30초 안에 "무엇을 고쳤는지"가 보이지 않음 |
| C. 실패 지문 → 재시도 정책 자동 생성 | 실패 트레이스 코퍼스에서 지문별 재시도 정책을 만들어 내는 도구 | 중간 | 매우 높음 | 5분 | 버림 — 산출물이 정책 파일이라 화면·수치로 보여 주기 어렵고, 심사위원 검증 비용이 큼 |

**고른 이유(A)**: 심사 프롬프트 3요소(성능·실패·수정)를 모두 실측 수치로 채우면서, 트레이스가 결과물의 *입력*이 되는 구조라 "의미 있는 사용"과 "독창성"을 동시에 만족한다.

## 2. 아이디어 게이트 ② — 우승작 역산 (동일 주최 Sentry × DEV 직전 회차)

직전 Sentry 후원 DEV 챌린지 = **DEV's Summer Bug Smash powered by Sentry** (2026-07-14~08-23, 수상 발표 2026-09-24). 수상작 3건:

| 수상작 | 누가 | 이긴 이유(공개 자료에서 읽히는 1줄) |
|---|---|---|
| "The Bug That Crashes Your Import Is the Lucky One" | @p0rt (Clear the Lineup) | 버그 1건을 실제 코드베이스에서 고치고 **코드 변경 자체**를 제시 — 제목이 역설로 훅을 만들고 본문이 그 역설을 수치로 증명 |
| "16 Redis commands. 0 spans. A hook that looked perfectly correct." | @vignesh_one (Clear the Lineup) | **텔레메트리 공백** 자체를 사건으로 다룸. 제목에 숫자 두 개(16, 0)로 모순을 즉시 보여 줌 |
| "Our SDK Cached One User's Answer and Served It to the Next One Who Asked" | @ailegend (Clear the Lineup) | 사용자에게 보이는 정확성 사고를 한 문장 서사로 압축 |

- 공통 패턴: **① 한 건의 구체적 사건 ② 제목에 숫자·모순 ③ 본문은 그 모순을 측정값으로 해소**. 여러 기능을 나열한 작품은 수상 목록에 없다.
- 우리 대응: 제목·도입에서 모순을 숫자로 제시하고(예: 같은 장애를 2번 돌렸는데 입력 토큰이 4.1배), 본문 전체를 한 사건의 추적으로 구성한다.

## 3. 아이디어 게이트 ③ — 차별화 1문장

> 다른 출품작은 Sentry를 **사람이 나중에 읽는 대시보드**로 쓰지만, WasteWatch는 에이전트가 자기가 방금 보낸 스팬을 **읽어서 다음 실행의 행동을 바꾸는 입력**으로 쓴다 — 감사(audit)가 곧 수정 지시가 된다.

## 4. 아이디어 게이트 ④ — 심사위원 30초 훅 + 첫 화면

**훅 1문장**: "The agent doesn't just send traces to Sentry — it reads its own traces back, finds the 62% of tokens it wasted, and stops wasting them."

**첫 화면(데모 페이지 최상단, 스크롤 없이)**: 좌우 2단 워터폴(v0 naive / v1 hardened) + 상단 4개 숫자(입력 토큰/실행, 비용/실행, p95 지연, 실패한 도구 호출)와 그 아래 감사 문장 1줄("turn 3에서 같은 `search_logs` 를 3번 호출 — 1,842 토큰 재전송"). 링크: Sentry 트레이스.

## 5. 설계 게이트 — ① 평가 환경

- 심사위원 실행 환경: **Bun 1.4.x + Node 22 이상** 어느 쪽에서도 `bun install && bun run bench`로 재현. API 키 없이도 기본 엔드포인트(OpenAI 호환, 무키)로 동작하고, `WASTEWATCH_BASE_URL`·`WASTEWATCH_API_KEY`·`WASTEWATCH_MODEL`로 임의 제공자 교체 가능.
- Sentry는 심사위원이 자기 DSN(`SENTRY_DSN`)을 넣으면 자기 조직에서 동일 스팬을 본다. 우리 DSN은 저장소에 넣지 않는다.
- 로그인·계정·DB·호스팅 의존 없음. 픽스처는 저장소 내 정적 JSON. 데모 페이지는 정적 HTML(GitHub Pages).
- 하드웨어 요구 없음(단일 프로세스, 네트워크는 모델 엔드포인트만).

## 6. 설계 게이트 — ② 데모 시나리오 (3분)

| 시각 | 화면 | 내용 |
|---|---|---|
| 0:00–0:15 | 데모 페이지 상단 | 훅 + 4개 숫자(v0 vs v1) |
| 0:15–0:50 | Sentry AI Agents → Conversations | 한 실행의 대화 재생: 어떤 도구를 왜 불렀는지 |
| 0:50–1:40 | Sentry 트레이스 워터폴(AI Spans 필터) | turn 3의 중복 `execute_tool search_logs` 3개 + 429 재시도, 6.8KB 런북이 매 턴 재전송되는 입력 토큰 계단 |
| 1:40–2:20 | 터미널 `bun run audit --run <id>` | 감사가 스팬에서 낭비 3건을 찾아 문장+토큰 수치로 출력 |
| 2:20–3:00 | 데모 페이지 v1 열 + Sentry 재실행 트레이스 | 수정 4건(도구 결과 캐시·인자 검증+수리·병렬 실행·턴 예산) 적용 후 같은 픽스처 수치 |

- 촬영 주체: 피클이 스크린샷·정적 페이지를 만들고, 화면 녹화가 필요하면 MG가 3분 녹화(선택). **영상 없이도 "작동 링크"(GitHub Pages 데모 + 공개 저장소)** 로 요건을 채운다.

## 7. 설계 게이트 — ③ MG 손 소요·지점

| 단계 | MG 행동 | 분 |
|---|---|---|
| DEV 계정 생성 | (피클이 coalsrbs7로 생성·인증) | 0 |
| 포스트 발행(제출) | **DEV에 붙여넣고 Publish** — 피클이 초안·이미지·태그까지 준비, MG는 검토 후 게시 버튼 | 5 |
| (선택) 3분 데모 영상 | 화면 녹화 후 업로드 | 0(안 하면 링크 데모) |
| 합계 | | **5분** (60분 이내) |

## 8. 설계 게이트 — ④ 규정 체크리스트

| 항목 | 요건 | 근거 | 확인일 |
|---|---|---|---|
| 참가 자격 | 18+, DEV 회원, 1인 1엔트리, 팀 최대 4인 | dev.to/challenges/sentry-2026-12-02 | 2026-12-16 |
| 지역 | 한국 제외 목록에 없음 | dev.to/page/official-hackathon-rules | 2026-12-16 |
| 기간 내 개발 | 2026-12-09 PST 이후 새 개발. 기존 프로젝트 재사용 불가 | 일반 규칙 (a)(iv) | 2026-12-16 |
| 제출 형식 | `#sentrychallenge` 태그 + 제출 템플릿 포스트, 영어 | 챌린지 페이지 | 2026-12-16 |
| 필수 요소 | 실트레이스·스크린샷·데모·(로그인 시) 테스트 계정 | 챌린지 페이지 | 2026-12-16 |
| AI 사용 | 허용, 다른 규정 준수 필요 | 챌린지 FAQ | 2026-12-16 |
| 오픈소스 차용 | 출처 표기 필요 | 챌린지 FAQ | 2026-12-16 |
| 비밀정보 | DSN·키 저장소 미포함(.env), 공개 저장소에 개인정보 없음 | 자체 규칙 | 2026-12-16 |
| 마감 | 2026-12-27 23:59 PST = 2026-12-28 16:59 KST (내부 12-26 23:59) | 챌린지 페이지 | 2026-12-16 |

## 9. 배점 대응표

배점은 공개되지 않는다. 공개된 심사 기준 3항목을 균등 배분(33.3점씩)으로 가정하고, 필수 요소 미충족은 그 자체로 탈락 사유로 본다.

| 심사 항목(공개 문구) | 배점(가정) | 대응 절·화면 | 근거 |
|---|---|---|---|
| Meaningful use of Sentry Agent Tracing | 33.3 | §10 스팬 계약 전체 · `src/telemetry/spans.ts` · Sentry AI Agents(Models/Tools/Conversations) | 모델·도구·토큰을 문서 규격 속성으로 전송, Conversations·Tool Errors 위젯을 실제로 채움 |
| How clearly the traces are explained | 33.3 | 데모 페이지 워터폴 + SUBMISSION.md §"What the traces showed"(스팬 id 인용) | 스팬 id·토큰 수치를 문장마다 인용 |
| Originality and creativity | 33.3 | `src/audit/*` — 자기 스팬 봉투를 다시 읽는 감사 루프 | Sentry를 피드백 루프에 넣는 사용은 공개 문서·예제에 없는 방식 |
| (필수) 데모 | — | GitHub Pages 데모 + README 실행 명령 | 영상 없이 작동 링크 |
| (보너스) Conversations | 가점 | `gen_ai.conversation.id` + 사용자 식별 | Conversations 탭에 실행별 재생 |
| (보너스) Broken tool calls | 가점 | v0의 잘못된 인자 3회 루프 vs v1의 1회 + 수리 | Tool Errors 위젯 |
| (보너스) Wasted tokens | 가점 | 감사 리포트의 토큰 낭비 3건 + 비용 환산 | 대시보드 비용 위젯과 대조 |

---

## 10. 구현 스펙 (구현 세션 입력)

### 10.1 스택
- Bun 1.4.5 + strict TypeScript 7(`tsc --noEmit`) · `oxlint --type-aware` · `oxfmt --check` · `bun test`
- 의존성: `@sentry/bun@11.27.0`, `zod@4.6.7`. 그 외 런타임 의존성 없음.
- `tsconfig`: strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes, noUnusedLocals/Parameters, erasableSyntaxOnly, verbatimModuleSyntax.

### 10.2 모듈
```
src/
  telemetry/spans.ts      // gen_ai 스팬 헬퍼 + 속성 계약 + Sentry.init(instrument.ts)
  telemetry/ledger.ts     // transport tee → runs/<id>/ledger.jsonl (Sentry가 받은 봉투 그대로)
  telemetry/cost.ts       // 단가표 → gen_ai.cost.* (USD)
  model/client.ts         // OpenAI 호환 chat completion + usage + 지연 측정 (fetch)
  agent/loop.ts           // 턴 루프, JSON 액션 프로토콜 파싱, 턴/토큰 예산
  agent/tools.ts          // search_logs, service_health, fetch_runbook, post_timeline
  agent/modes.ts          // v0-naive / v1-hardened 정책 차이
  fixtures/*.json         // 장애 3종(로그·헬스·런북), 429 시뮬레이션 포함
  audit/detect.ts         // 낭비 패턴 감지(중복 호출·재시도 폭주·컨텍스트 비대·실패 루프)
  audit/report.ts         // 사람이 읽는 감사 리포트(문장 + 토큰/비용)
  bench.ts                // 모드×픽스처×반복 실행 → bench/results.json + 표
  audit.ts                // 저장된 실행 하나를 감사
  demo/build.ts           // ledger + results → demo/index.html (자체 완결)
  index.ts                // CLI: run | bench | audit | demo
```

### 10.3 스팬 계약 (Sentry 문서 규격, 2026-11-23/11-04 확인)
- `invoke_agent {agent}` / op `gen_ai.invoke_agent` / `gen_ai.operation.name=invoke_agent`, `gen_ai.agent.name`, `gen_ai.input.messages`, (완료 시) `gen_ai.output.messages`
- `chat {model}` / op `gen_ai.chat` / `gen_ai.operation.name=chat`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.system_instructions`, `gen_ai.input.messages`, `gen_ai.tool.definitions`, `gen_ai.output.messages`, `gen_ai.response.finish_reasons`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.cost.total_tokens`
- `execute_tool {tool}` / op `gen_ai.execute_tool` / `gen_ai.operation.name=execute_tool`, `gen_ai.tool.name`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`, 실패 시 `span.setStatus({code:2})` + `error.type`
- 공통: `Sentry.setConversationId(<run conversation id>)`, `Sentry.setUser({id:'wastewatch-bench'})`, `tracesSampleRate: 1.0`
- 스팬 계층: invoke_agent → (chat | execute_tool) 형제. chat 는 도구 실행 전에 닫는다.
- 메시지는 `{role, parts:[{type,content}]}` JSON 문자열. 도구 호출/응답은 `tool_call`/`tool_call_response` + 공유 `id`.

### 10.4 v0 → v1 수정 4건 (포스트의 "how you fixed it")
1. **도구 결과 캐시**: 동일 (tool,args) 재호출 시 모델에는 결과 ID 참조만 보낸다(페이로드 재전송 없음), 스팬에 `wastewatch.cache_hit=true`. (v0는 매번 재실행·재전송)
2. **인자 검증 + 수리 루프**: zod로 도구 인자 검증, 실패 시 `error.type=invalid_tool_args` 1회 스팬 + 모델에 수리 지시. 동일 실패 2회면 중단. (v0는 같은 실패 5회 반복)
3. **병렬 도구 실행**: 한 턴의 독립 도구 호출을 `Promise.all`로. (v0는 순차)
4. **턴·토큰 예산**: 턴 8·입력 토큰 60k 상한, 초과 시 부분 답변 + `wastewatch.budget_exceeded=true`. (v0는 무한정 증가)
- 429 처리: v0는 즉시 5회 시도(백오프 없음), v1은 시도 2회·500ms 간격.

### 10.5 측정·집계 (bench)
- 실행 1건 = 픽스처 1개 × 1회. 모드 2 × 픽스처 3 × 반복 5 = 30 실행.
- 실행별 집계: 입력/출력 토큰 합, 비용 합(단가표), 지연(합·p50·p95), chat 호출 수, 도구 호출 수, 실패 도구 호출 수, 캐시 적중 수, 턴 수.
- 결과: `bench/results.json` + 콘솔 표 + README 표(중앙값·IQR). **모델 응답 변동을 명시**하고 온도·모델·실행 시각을 기록.

### 10.6 감사 규칙 (audit)
원장(ledger.jsonl = SDK가 Sentry로 보낸 봉투의 span item)만 읽어 아래를 판정한다. 각 발견은 `{pattern, span_ids, tokens_wasted_est, cost_usd_est, sentence}`.
- `duplicate_tool_call`: 같은 (tool, args) 2회 이상 → 추정 낭비 = 중복 결과 토큰 × 잔여 턴 수
- `retry_storm`: 같은 chat 요청의 연속 재시도 3회 이상 → 추정 낭비 = 재시도 회차의 프롬프트 토큰 합
- `context_bloat`: 단일 도구 결과가 입력 토큰의 40% 이상 → 잔여 턴 수만큼 반복 전송된 토큰
- `failed_tool_loop`: 같은 error.type 2회 이상 → 그 사이 chat 호출의 입력 토큰
- 토큰 추정은 `estimateTokens(text) = ceil(chars/4)`로 명시(추정값 라벨), 비용은 단가표. **실측 대조**: 같은 실행의 chat 스팬 `gen_ai.usage.*` 합계를 함께 출력해 추정과 실측을 구분.

### 10.7 수용 기준 (감사가 판정)
1. v1이 v0보다 픽스처 3종 모두에서 입력 토큰/실행 중앙값이 낮고, p95 지연이 낮거나 같다. (숫자가 뒤집히면 포스트에 그대로 쓰고 원인을 분석)
2. 실패 도구 호출 수: v0 ≥ 3, v1 ≤ 1 (픽스처에 429·잘못된 인자를 심어 강제)
3. 모든 스팬이 §10.3 계약을 만족(테스트로 고정). 필수 속성 누락 0건.
4. `bun test` 통과 · `tsc --noEmit` 0 오류 · `oxlint --type-aware` 0 경고 · `oxfmt --check` 통과.
5. 실제 Sentry 조직에서 AI Agents 대시보드(Models/Tools/Conversations)에 데이터가 보인다(스크린샷 첨부).
6. `demo/index.html`이 네트워크 없이 열리고, 상단 30초 훅 숫자가 `bench/results.json` 값과 일치.
7. README만 보고 심사위원이 API 키 없이 `bun run bench`를 실행할 수 있다(문서화된 기본 엔드포인트).
8. 저장소에 비밀·개인정보 없음(SENTRY_DSN은 .env).
