# balance-table

한 끼의 영양 균형과 맛 시너지로 7일(21끼) 동안 목표 점수를 넘기는 요리 덱 빌딩 게임 프로토타입.
점수·규칙은 모두 룰 엔진(코드)이 정한다. 소형 AI 멘트는 나중에 붙이며, 기본 실행은 AI 없이 돈다.

## 실행

```
npm install
npm run build:web                              # 웹 화면 → dist/index.html (브라우저로 열면 바로 플레이)
npm run play -- --weather preset:heatwave      # 직접 플레이(터미널)
npm run auto -- --seed 1 --weather preset:mild --log   # 자동 플레이 + 끼니별 D-Day 로그
npm test                                       # 테스트
npm run balance                                # 밸런스 기준(data/balance.json) 측정, --set 경로=값 으로 시험, --apply 로 목표 점수 반영
```

| 옵션 | 뜻 |
|---|---|
| `--weather live` | Open-Meteo 실제 예보(기본). 실패하면 계절 기반 가상 날씨 |
| `--weather synthetic` | 가상 날씨(시드 고정) |
| `--weather preset:<mild\|heatwave\|monsoon\|coldwave>` | `data/weather-presets.json`의 7일 시험 날씨 |
| `--days 7` `--seed 42` `--start 2026-12-17` `--lat` `--lon` | 기간·난수 시드·시작일·위치 |
| (기본) | AI 없음, 멘트 출력 안 함 |
| `--ai mock` | 정상/깨진 응답/시간 초과를 섞는 가짜 AI(폴백 시험) |
| `--ai http://localhost:8080 --ai-model 이름` | OpenAI 호환 로컬 서버(llama.cpp·Ollama 등)의 소형 모델 |
| `--log` `--verbose` | 끼니별 D-Day 차감 로그 / AI 폴백 이유 |

## 구조

| 파일 | 하는 일 |
|---|---|
| `data/cards.json` | 본재료·양념·가열기구 카드 |
| `data/rules.json` | 모든 규칙 숫자(한 판 길이, 성립 규칙, 레시피, 시너지, 신선도, 날씨 감소, 영양, 컨디션, 클리어 조건) |
| `data/balance.json` | 밸런스 판단 기준(돈·가게·신선도가 점수에 보이는지, 클리어 비율 등) |
| `data/weather-presets.json` | 7일 시험 날씨 |
| `data/fallback-lines.json` | AI 폴백 멘트 |
| `src/cook.ts` | 요리 성립 검사, 영양 기본점수 × 곱연산 배수 |
| `src/freshness.ts` | 날씨 → 유통기한 감소, D-Day 상태 |
| `src/engine.ts` | 7일·21끼 진행, 미리보기, 상태 표시값 |
| `src/settlement.ts` | 일일 결산(컨디션), 승패 판정 |
| `src/weather.ts` | 실제 예보·가상 날씨·프리셋 |
| `src/ai/` | AI 프롬프트, 응답 검사, 폴백, 연결 방법 |
| `src/sim.ts`, `scripts/balance.ts` | 자동 플레이 전략 4가지와 밸런스 측정기 |
| `src/solver.ts` | 가능한 요리 전부 따지기(힌트·자동 플레이) |
| `src/cli.ts` | 터미널 화면 |
| `src/web/main.ts`, `web/index.html` | 웹 화면(같은 룰 엔진을 브라우저에서 실행) |
| `scripts/build-web.mjs` | 웹 화면을 파일 하나로 묶기 |
| `src/data.ts` | 규칙 JSON을 코드에 묶기(터미널·웹 공용) |
