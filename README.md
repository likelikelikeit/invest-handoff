# invest-handoff

개인 투자 관리·리서치 웹앱. 설계는 [SPEC.md](SPEC.md), 에이전트 작업 규약은 [AGENTS.md](AGENTS.md).

모의투자 대회는 별도 `모의투자` 탭에서 관리한다. 계좌·분석·주문·체결과 전용 MCP의 범위·배포 순서는 [모의투자 안내](docs/SIMULATION.md). 현재 가격·환율 기준 예비 운용이며 배당·분할 자동 반영과 최종 심사는 후속 단계다.

- 프론트 `web/` — Svelte 5 + Vite, GitHub Pages (`https://likelikelikeit.github.io/invest-handoff/`)
- 백엔드 `worker/` — Cloudflare Worker `invest-api` (`https://invest-api.hyungjin0416.workers.dev`) + D1 `invest`
- MCP `mcp/` — Cloudflare Worker `invest-mcp` (`https://invest-mcp.hyungjin0416.workers.dev`). Claude 커스텀 커넥터가 같은 D1을 읽는다

## 로컬 개발

```bash
npm install                      # 루트에서 한 번 (web, worker, mcp 전부 설치)
npm run dev                      # 프론트 http://localhost:5173/invest-handoff/
npm test                         # Vitest
npm run db:migrate:local -w worker
npm run worker:dev               # Worker http://127.0.0.1:8787/health
```

API 스모크 테스트는 로컬 Worker를 띄운 상태에서 `node worker/scripts/smoke.mjs http://127.0.0.1:8787 local-dev-token`.

## 보유 시드 (portfolio.json → D1)

```bash
cd worker
node scripts/seed.mjs            # ../portfolio.json → .seed/seed.sql (gitignore)
npx wrangler d1 execute invest --remote --file .seed/seed.sql
```

여러 번 돌려도 같은 결과(upsert). 로컬은 `--remote` 대신 `--local`.

## 시세 백필 (최초 한 번, 또는 종목을 많이 추가한 뒤)

```bash
cd worker
node scripts/backfill.mjs          # 이력이 부족한 추적 종목만 5년치 (--local, --all, --range 10y)
SEC_USER_AGENT="이름 이메일" node scripts/sec-sync.mjs   # 미국 종목 분기 재무(SEC, 분할 보정). 맥 미니가 매일 돌린다. 새 미국 종목을 추가한 뒤 바로 돌려도 된다
```

크론은 5분 틱 하나(`*/5 * * * *`, `src/cron/tick.js`)다. 장중에는 5분마다 오늘 봉(야후 묶음 시세, 바뀐 값만 저장), 장 마감 뒤 하루 한 번 확정·보유 스냅샷·의견 평가, 매일 08:30 KST 거시(FRED·ECOS), 장이 닫힌 시간에는 재무·컨센서스·실적일을 하루 한 바퀴 순환한다(`FRED_API_KEY`, `ECOS_API_KEY`, `DART_API_KEY` 시크릿). 실행 기록은 meta `cron:quotes`·`cron:kr`·`cron:us`·`cron:fund`·`cron:misc`. 로컬 시험: `npx wrangler dev --test-scheduled` 후 `curl "http://127.0.0.1:8787/__scheduled?cron=*/5+*+*+*+*"`.

## API (전부 `Authorization: Bearer <APP_TOKEN>`, `/health`만 예외)

| 경로 | 설명 |
|---|---|
| `GET /portfolio` | 보유(종목 정보 포함) + 현금 |
| `POST /portfolio/merge` | `{rows, asOwned}` ysym 기준 upsert. asOwned면 보유도 덮어씀 |
| `PUT·DELETE /portfolio/positions/:securityId` | 보유 한 종목 (수량이 바뀌면 응답 `changes`) |
| `GET /portfolio/changes?pending=1`, `PATCH /portfolio/changes/:id` | 보유 변화 기록과 이유 `{reason}` 또는 `{skipped:true}` |
| `GET·POST /portfolio/scenarios`, `DELETE /portfolio/scenarios/:id` | 저장한 시뮬 |
| `GET·POST /securities`, `GET·PATCH·DELETE /securities/:id` | 종목. PATCH로 자산군·연 기대수익률(%) 설정, DELETE는 숨김(archived_at) |
| `GET·POST /watchlist`, `DELETE /watchlist/:id` | 관심종목 |
| `GET /prices/:id?range=1m\|3m\|1y\|3y\|5y\|10y\|max` | 일봉 `[[date,o,h,l,c,v]]` + 전체 이력 first/last/count |
| `POST /prices/:id/backfill` | 이력이 비었으면 5년, 있으면 최근 5일 |
| `GET /views?security_id=&rating=&from=`, `GET /views/latest` | 투자의견 이력 필터 조회, 종목별 최신 의견 조회 |
| `POST /views`, `PATCH·DELETE /views/:id` | 새 투자의견 기록, 기존 의견 편집·삭제. `as_of: "YYYY-MM-DD"`를 주면 그날 종가로 소급 기록(`backdated`) |
| `GET /fundamentals/:id` | 분기·연간 재무, 최근 컨센서스, 다음 실적일 |
| `POST /fundamentals/:id/refresh` | 해당 종목 재무·컨센서스 즉시 갱신 |
| `GET·POST /scenarios?security_id=`, `DELETE /scenarios/:id` | 종목별 bear/base/bull 밸류에이션 가정 조회·저장·삭제 |
| `GET /tech/:id?side=buy|sell` | 판정 계기판(5지표·라벨·참고, 지연 현재가 포함) |
| `POST /tech/:id/calls`, `PATCH /tech/calls/:id`, `GET /tech/calls?security_id=` | 판정 기록·행동·목록 (1주·1개월 뒤 가격은 크론) |
| `GET·POST /tech/rules`, `GET /tech/rules/history` | 판정 규칙(저장 = 새 버전) |
| `GET /events?from=&to=`, `POST /events`, `DELETE /events/:id` | 일정 조회·직접 추가·삭제(직접 넣은 것만) |
| `GET /macro?from=`, `POST /macro/dots`, `POST /macro/refresh?backfill=1` | 거시 시계열·점도표 입력·즉시 갱신 |
| `GET·POST /coverage/suspensions`, `DELETE /coverage/suspensions/:id` | 커버리지 중단(§5.2.9). 최신 의견을 철회하고 그때 가격을 얼린다. 지우면 철회도 풀린다. `/views/latest`는 중단 종목을 빼고 `suspended`로 따로 준다 |
| `GET·POST /notes`, `PATCH·DELETE /notes/:id`, `GET /notes/tags` | 테마·섹터 메모(§5.9). `?tag=&security_id=&stance=` 필터, `as_of`로 소급 기록 |
| `GET /drafts?status=pending\|applied\|discarded\|all` | MCP가 넣은 초안 대기열 |
| `POST /drafts/:id/apply` | 초안 반영. 보유는 `{rows, cash}`를 주면 그쪽이 이김, 의견은 제출 시점으로 기록 |
| `POST /drafts/:id/discard` | 초안 버리기(기록은 남음) |
| `GET /status` | 크론 마지막 실행 보고 |
| `GET /cash`, `PUT /cash/KRW\|USD` | 현금 |
| `GET /quotes?symbols=`, `GET /search?q=`, `POST /import?mt=` | 기존 worker.js 경로 |

로컬에서 스크린샷 가져오기를 키 없이 시험하려면 `worker/.dev.vars`에 `IMPORT_LLM_PROVIDER=mock`을 넣는다(가짜 행을 돌려준다).

Worker 로컬 비밀값은 `worker/.dev.vars.example`를 `worker/.dev.vars`로 복사해서 채운다.

국내 재무는 DART가 우선이고 `DART_API_KEY`가 없거나 고유번호가 비어 있으면 네이버 재무를 폴백으로 쓴다. 국내 종목 상세의 `종목 정보`에서 DART 회사 고유번호(8자리)를 저장할 수 있다. 네이버와 Yahoo는 비공식 소스라 실패해도 앱은 저장된 마지막 데이터 또는 “데이터 없음”을 표시한다.

## Cloudflare 최초 설정 (한 번)

```bash
cd worker
npx wrangler login               # 브라우저로 Cloudflare 계정 인증
npx wrangler d1 create invest    # 나온 database_id를 wrangler.toml에 넣는다
npx wrangler d1 migrations apply invest --remote
npx wrangler deploy
```

## MCP 서버 (Claude 커스텀 커넥터)

`invest-mcp`는 앱과 같은 D1을 **읽기 전용**으로 보는 별도 Worker다. 계산(비중·수익률·TTM·PER)은 툴이 끝내서 넘기고, Claude는 읽기만 한다.

```bash
cd mcp
npx wrangler secret put APP_TOKEN   # invest-api와 같은 값
npx wrangler deploy
npm test                            # OAuth 전 구간 + 툴 결과 (실제 SQLite)
```

연결: Claude → 설정 → 커넥터 → 커스텀 커넥터 추가 → `https://invest-mcp.hyungjin0416.workers.dev/mcp`.
로그인 화면이 뜨면 앱에서 쓰는 **앱 토큰**을 붙여넣는다(계정·비밀번호 없음). 접근 토큰 30일, 갱신 토큰 180일.

| 툴 | 주는 것 |
|---|---|
| `get_portfolio` | 보유·수량·평단·최신 종가·원화 평가금액·비중·손익·현금 |
| `get_investment_views` | 투자의견 이력(등급·목표가·근거)과 지난 의견 성과 요약 |
| `get_company_view` | 한 종목의 시세·52주 범위·보유·재무(TTM)·컨센서스·의견·판정·일정 |
| `get_calendar` | 기간별 실적·거시·직접 넣은 일정 (기본 30일) |
| `get_macro` | 거시 시계열 최신값·1년 전 대비·점도표 중간값 |
| `get_tech_calls` | 기술적 판정 기록과 1주·1개월 뒤 가격 |
| `submit_portfolio_import` | 사진에서 읽은 보유·현금을 **제안**(초안) |
| `add_investment_view` | 대화에서 정리한 투자의견을 **제안**(제출 시점·가격을 얼려서) |
| `get_notes` | 테마·섹터 메모와 연결 종목의 기록 이후 수익률(사실) |
| `add_note` | 테마·섹터 메모를 **제안**(초안) |
| `suspend_coverage` | 커버리지 중단을 **제안**(현재 의견 철회, 제출 시점 가격을 얼려서) |
| `get_pending_drafts` | 아직 승인 안 된 제안 목록 |

쓰기 툴은 실제 데이터를 바꾸지 않는다. `import_drafts`에 쌓고, 앱 홈의 **가져오기 대기**에서 확인·수정한 뒤 반영할 때만 보유·현금·의견이 바뀐다(SPEC §7.9). 폰에서 증권사 화면을 Claude/ChatGPT에 찍어 보내면 그쪽 모델이 표를 읽어 넣어 주므로, 앱 안 `/import`용 LLM 키가 없어도 가져오기가 된다.

## 비밀

`portfolio.json`, `.dev.vars`, 토큰, API 키는 커밋하지 않는다. Worker 시크릿은 `npx wrangler secret put 이름`으로 넣는다.
