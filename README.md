# ☀️ AI 일간 브리핑 어시스턴트

오늘의 **날씨 + 환율 + 뉴스 헤드라인**을 자동 수집해 **Claude가 한 편의 하루 브리핑**으로 합성하는 웹앱입니다.
검색(벡터) 없이 _외부 사실 → 프롬프트 주입 → LLM 합성_ 만 하는 **주입형 RAG**의 가장 단순한 형태를 체험합니다.

```
외부 소스에서 오늘의 사실 retrieve  →  프롬프트에 augment  →  Claude가 generate
   (날씨·환율·뉴스, 병렬 호출)            (단일 프롬프트 합성)        (3~5문장 브리핑)
```

---

## 📌 이번 작업 주요 내용

기술 명세서(`daily-briefing-spec.md` v1.0)를 그대로 반영해 MVP를 빌드하고, 실제 화면 렌더링까지 검증했습니다.

### 구현 범위
- **단일 백엔드(`server.js`)** — 서버리스 함수 역할. 외부 3종을 `Promise.allSettled`로 **병렬 수집** → **Claude 1회** 호출로 브리핑 합성.
- **정적 프론트(`public/`)** — 히어로(AI 브리핑) + 3카드(날씨/환율/뉴스) 단일 대시보드.
- **키 최소화 설계** — 날씨·환율·뉴스는 모두 **무키 소스**를 기본 사용. 필수 키는 Claude(`ANTHROPIC_API_KEY`) 1개뿐이며, 그마저 없으면 **데이터 기반 로컬 요약**으로 폴백해 앱이 멈추지 않음.

### 적용한 외부 API
| 소스 | 용도 | 키 | 기본 동작 |
|------|------|----|----------|
| Open-Meteo | 날씨 | 불필요 | 무키 (한국 20개 도시 한글→영문 별칭 매핑) |
| ExchangeRate-API / open.er-api.com | 환율 | 선택 | 키 없으면 무키 엔드포인트 |
| GNews / Google News RSS | 헤드라인 | 선택 | 키 없으면 RSS 무키(백엔드 XML 파싱) |
| Anthropic Claude | 브리핑 생성 | 권장 | `claude-haiku-4-5-20251001`, 키 없으면 로컬 요약 |

### 명세 수용 기준(DoD) 충족
- ✅ 진입 즉시 브리핑 + 3카드 자동 채움 (서울 기준 실측 검증)
- ✅ 키가 프론트엔드에 미노출 — 모든 키 백엔드 `.env`, 프론트는 `/api/briefing`만 호출
- ✅ API 1개 실패해도 나머지 정상 표시 (부분 degradation + 카드별 재시도)
- ✅ loading(skeleton+shimmer) / 부분실패 / 전체 error 상태 모두 화면으로 존재
- ✅ 본문 대비 ≥4.5:1, 키보드로 "다시 생성" 도달(skip-link·focus-visible)
- ✅ Claude 브리핑이 주어진 수치를 정확히 인용(환각 방지 system 규칙)

### 비기능 요구사항 반영
- **캐싱**: TTL 캐시(날씨 10분·환율 1시간·뉴스 15분)로 무료 한도 보호.
- **접근성**: 다크모드·`prefers-reduced-motion` 자동 대응, `tabular-nums`, 시맨틱 색 토큰.
- **출처 표기**: 푸터에 Open-Meteo(CC BY 4.0)·환율·뉴스 출처 명시.

### 빌드 중 발견·수정한 버그
1. Open-Meteo 지오코더가 한글 도시명(`서울`)을 못 찾던 문제 → 주요 20개 도시 한글→영문 별칭 매핑 추가.
2. `.error-banner { display:flex }`가 `[hidden]` 속성을 덮어써 에러 배너가 사라지지 않던 CSS 버그 → `.error-banner[hidden] { display:none }` 규칙 추가.

---

## 빠른 시작

```bash
npm install
cp .env.example .env     # (Windows PowerShell) copy .env.example .env
npm start
```

브라우저에서 **http://localhost:3000** 접속 → 진입 즉시 브리핑이 자동 생성됩니다.

> **키가 하나도 없어도 바로 동작합니다.** 날씨·환율·뉴스는 모두 무키 소스를 기본 사용하고,
> Claude 키(`ANTHROPIC_API_KEY`)가 없으면 데이터 기반 **로컬 요약**으로 대체합니다.
> 진짜 AI 브리핑을 보려면 `.env`에 `ANTHROPIC_API_KEY`만 채우면 됩니다.

## 아키텍처 (보안 원칙)

**모든 비밀 키는 백엔드(`server.js`)에만 둡니다.** 프론트엔드는 자체 `/api/briefing`만 호출하며 키를 절대 보지 않습니다.

| 소스 | 용도 | 키 | 기본 동작 |
|------|------|----|----------|
| [Open-Meteo](https://open-meteo.com/) | 날씨 | 불필요 | 무키 |
| [ExchangeRate-API](https://www.exchangerate-api.com/) | 환율 | 선택 | 키 없으면 `open.er-api.com` 무키 |
| [GNews](https://gnews.io/) / Google News RSS | 헤드라인 | 선택 | 키 없으면 RSS 무키(백엔드 파싱) |
| [Anthropic Claude](https://docs.claude.com/) | 브리핑 생성 | 선택(권장) | 키 없으면 로컬 요약 |

- **병렬 수집**: 외부 3종을 `Promise.allSettled`로 동시 호출 후 Claude 1회.
- **TTL 캐시**: 날씨 10분 · 환율 1시간 · 뉴스 15분 (무료 한도 보호).
- **부분 degradation**: 한 소스가 실패해도 나머지 카드는 정상 표시됩니다.

## 구성 파일

| 파일 | 역할 |
|------|------|
| `server.js` | 서버리스 함수 역할의 단일 백엔드 — 수집·캐시·Claude 호출 |
| `public/index.html` | 대시보드 마크업(히어로 + 3카드) |
| `public/styles.css` | 디자인 토큰·다크모드·skeleton·접근성 |
| `public/app.js` | `/api/briefing` 호출, 상태(loading/부분실패/error) 렌더 |
| `.env` | 키 보관 (git 제외) |

## 배포 (Render)

> **GitHub Pages 불가** — 이 앱은 키를 보관하고 API를 호출하는 백엔드(`server.js`)가 필요합니다.
> Pages는 정적 파일만 호스팅하므로, Node를 실행하는 호스트(Render 등)에 배포해야 동작합니다.

1. [render.com](https://render.com) 가입 → **New ▸ Blueprint**
2. 이 GitHub 리포지토리 연결 → 리포의 `render.yaml`을 자동 인식
3. 배포 직전 환경변수 입력 화면에서 **`ANTHROPIC_API_KEY`** 에 본인 키 붙여넣기 (리포에는 저장되지 않음)
4. **Apply** → 빌드(`npm install`) + 실행(`npm start`) 후 `https://<이름>.onrender.com` 공개 URL 생성

`PORT`는 Render가 자동 주입하며 서버가 이를 사용합니다(`process.env.PORT`). 무료 플랜은 첫 접속 시 ~50초 콜드스타트가 있을 수 있습니다.

## UI/UX

- **위계**: AI 브리핑(히어로)이 최상위, 원본 데이터 3카드는 보조.
- **상태**: loading은 스피너 대신 **skeleton + shimmer**, 부분 실패 / 전체 error 모두 화면으로 존재.
- **접근성**: 본문 대비 ≥4.5:1, 키보드 포커스, skip-link, `prefers-reduced-motion`·다크모드 자동 대응, `tabular-nums`.
- **출처 표기**: 푸터에 Open-Meteo(CC BY 4.0)·환율·뉴스 출처 명시.

## 출처

날씨 © Open-Meteo (CC BY 4.0) · 환율 ExchangeRate-API · 헤드라인 Google News · 브리핑 Anthropic Claude
