// =====================================================================
//  AI 일간 브리핑 어시스턴트 — 백엔드 (서버리스 함수 역할의 단일 Express 서버)
//
//  핵심 원칙: 모든 비밀 키는 이 백엔드에만 둔다. 프론트는 /api/briefing 만 호출.
//  데이터 흐름 = 주입형 RAG: 외부 사실 retrieve → 프롬프트 augment → Claude generate
// =====================================================================

import express from "express";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

// --- .env 로드 (의존성 없이 직접 파싱) ---------------------------------
const __dirname = path.dirname(fileURLToPath(import.meta.url));
await loadEnv(path.join(__dirname, ".env"));

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, "public")));

// =====================================================================
//  TTL 캐시 (무료 한도 보호 + 응답 속도 개선)
// =====================================================================
const cache = new Map();
function cacheGet(key) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  cache.delete(key);
  return null;
}
function cacheSet(key, value, ttlMs) {
  cache.set(key, { value, expires: Date.now() + ttlMs });
}
const TTL = {
  weather: 10 * 60 * 1000, // 10분
  fx: 60 * 60 * 1000, // 1시간
  news: 15 * 60 * 1000, // 15분
};

// fetch 타임아웃 헬퍼 (외부 API 지연 방어)
async function fetchJson(url, { timeout = 8000, ...opts } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = res.headers.get("content-type") || "";
    return ct.includes("json") ? await res.json() : await res.text();
  } finally {
    clearTimeout(t);
  }
}

// =====================================================================
//  1) 날씨 — Open-Meteo (무키)
// =====================================================================
const WMO = {
  0: "맑음",
  1: "대체로 맑음",
  2: "구름 조금",
  3: "흐림",
  45: "안개",
  48: "짙은 안개",
  51: "약한 이슬비",
  53: "이슬비",
  55: "강한 이슬비",
  56: "약한 어는 이슬비",
  57: "강한 어는 이슬비",
  61: "약한 비",
  63: "비",
  65: "강한 비",
  66: "약한 어는 비",
  67: "강한 어는 비",
  71: "약한 눈",
  73: "눈",
  75: "강한 눈",
  77: "싸락눈",
  80: "약한 소나기",
  81: "소나기",
  82: "강한 소나기",
  85: "약한 눈소나기",
  86: "강한 눈소나기",
  95: "천둥번개",
  96: "우박 동반 천둥번개",
  99: "강한 우박 동반 천둥번개",
};
const WMO_ICON = (code) => {
  if (code === 0 || code === 1) return "☀️";
  if (code === 2) return "🌤️";
  if (code === 3) return "☁️";
  if (code === 45 || code === 48) return "🌫️";
  if (code >= 51 && code <= 67) return "🌧️";
  if (code >= 71 && code <= 77) return "❄️";
  if (code >= 80 && code <= 82) return "🌦️";
  if (code >= 85 && code <= 86) return "🌨️";
  if (code >= 95) return "⛈️";
  return "🌡️";
};

// Open-Meteo 지오코딩은 한글 도시명을 못 찾으므로 흔한 한국 도시는 영문으로 변환
const CITY_ALIAS = {
  서울: "Seoul", 부산: "Busan", 인천: "Incheon", 대구: "Daegu",
  대전: "Daejeon", 광주: "Gwangju", 울산: "Ulsan", 세종: "Sejong",
  수원: "Suwon", 성남: "Seongnam", 고양: "Goyang", 용인: "Yongin",
  창원: "Changwon", 청주: "Cheongju", 전주: "Jeonju", 천안: "Cheonan",
  제주: "Jeju", 춘천: "Chuncheon", 강릉: "Gangneung", 포항: "Pohang",
};

async function geocode(city) {
  if (!city) return { name: "서울특별시", latitude: 37.5665, longitude: 126.978 };
  const key = `geo:${city}`;
  const cached = cacheGet(key);
  if (cached) return cached;
  // 한글명 → 영문명 변환(별칭 우선, 없으면 "구/시" 접미사 제거 후 별칭 재시도)
  const query =
    CITY_ALIAS[city] ||
    CITY_ALIAS[city.replace(/(특별시|광역시|특별자치시|특별자치도|시|군|구)$/u, "")] ||
    city;
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
    query
  )}&count=1&language=ko&format=json`;
  const data = await fetchJson(url);
  const r = data?.results?.[0];
  if (!r) throw new Error(`도시를 찾을 수 없음: ${city}`);
  const sameAdmin = r.admin1 && (r.admin1 === r.name || r.admin1.includes(r.name) || r.name.includes(r.admin1));
  const place = {
    name: r.admin1 && !sameAdmin ? `${r.name}, ${r.admin1}` : r.name,
    latitude: r.latitude,
    longitude: r.longitude,
  };
  cacheSet(key, place, 24 * 60 * 60 * 1000);
  return place;
}

async function getWeather(city) {
  const place = await geocode(city);
  const key = `weather:${place.latitude},${place.longitude}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}` +
    `&longitude=${place.longitude}` +
    `&current=temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m` +
    `&daily=temperature_2m_max,temperature_2m_min&timezone=auto`;
  const data = await fetchJson(url);
  const code = data.current.weather_code;
  const result = {
    city: place.name,
    temp: Math.round(data.current.temperature_2m),
    text: WMO[code] ?? "알 수 없음",
    icon: WMO_ICON(code),
    wind: Math.round(data.current.wind_speed_10m),
    humidity: data.current.relative_humidity_2m,
    tmax: Math.round(data.daily.temperature_2m_max[0]),
    tmin: Math.round(data.daily.temperature_2m_min[0]),
  };
  cacheSet(key, result, TTL.weather);
  return result;
}

// =====================================================================
//  2) 환율 — open.er-api.com (무키 대안, 출처 표기 조건)
// =====================================================================
async function getFx() {
  const key = "fx:USD";
  const cached = cacheGet(key);
  if (cached) return cached;

  // 키가 있으면 ExchangeRate-API v6, 없으면 무키 open 엔드포인트
  const apiKey = process.env.EXCHANGERATE_API_KEY;
  const url = apiKey
    ? `https://v6.exchangerate-api.com/v6/${apiKey}/latest/USD`
    : `https://open.er-api.com/v6/latest/USD`;
  const data = await fetchJson(url);
  if (data.result !== "success") throw new Error("환율 응답 실패");
  const rates = data.conversion_rates || data.rates;
  const result = {
    base: "USD",
    pairs: [
      { code: "KRW", symbol: "₩", value: rates.KRW },
      { code: "JPY", symbol: "¥", value: rates.JPY },
      { code: "EUR", symbol: "€", value: rates.EUR },
    ],
    updated: data.time_last_update_utc || data.time_last_update_unix || null,
  };
  cacheSet(key, result, TTL.fx);
  return result;
}

// =====================================================================
//  3) 뉴스 — 옵션 A(GNews·키) 우선, 없으면 옵션 B(Google News RSS·무키)
// =====================================================================
async function getNews() {
  const key = "news:kr";
  const cached = cacheGet(key);
  if (cached) return cached;

  let articles;
  const gnewsKey = process.env.GNEWS_API_KEY;
  if (gnewsKey) {
    const url = `https://gnews.io/api/v4/top-headlines?lang=ko&country=kr&max=5&token=${gnewsKey}`;
    const data = await fetchJson(url);
    articles = (data.articles || []).slice(0, 5).map((a) => ({
      title: a.title,
      url: a.url,
      source: a.source?.name || "",
    }));
  } else {
    // 무키: Google News RSS (XML) — 반드시 백엔드에서 fetch + 파싱
    const xml = await fetchJson(
      "https://news.google.com/rss?hl=ko&gl=KR&ceid=KR:ko"
    );
    articles = parseRss(xml).slice(0, 5);
  }
  if (!articles.length) throw new Error("뉴스 없음");
  const result = { articles };
  cacheSet(key, result, TTL.news);
  return result;
}

function parseRss(xml) {
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(xml)) && items.length < 10) {
    const block = m[1];
    const title = pick(block, "title");
    const link = pick(block, "link");
    const source = pick(block, "source");
    if (title) items.push({ title: decodeXml(title), url: link, source: decodeXml(source) });
  }
  return items;
}
function pick(block, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`);
  const m = re.exec(block);
  if (!m) return "";
  return m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim();
}
function decodeXml(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// =====================================================================
//  4) Claude — 데이터 주입 프롬프트로 브리핑 생성 (백엔드에서만 호출)
// =====================================================================
function buildUserPrompt({ date, weather, fx, news }) {
  const usdkrw = fx?.pairs.find((p) => p.code === "KRW")?.value;
  const usdjpy = fx?.pairs.find((p) => p.code === "JPY")?.value;
  const headlines = (news?.articles || [])
    .map((a, i) => `${i + 1}. ${a.title}`)
    .join("\n");
  return (
    `[오늘 날짜] ${date}\n` +
    `[위치] ${weather?.city ?? "알 수 없음"}\n` +
    (weather
      ? `[날씨] 현재 ${weather.temp}°C, ${weather.text}, 최고 ${weather.tmax}° / 최저 ${weather.tmin}°\n`
      : `[날씨] 데이터 없음\n`) +
    (fx
      ? `[환율] USD→KRW ${usdkrw ? Math.round(usdkrw).toLocaleString() : "?"}, USD→JPY ${
          usdjpy ? usdjpy.toFixed(2) : "?"
        }\n`
      : `[환율] 데이터 없음\n`) +
    `[뉴스 헤드라인]\n${headlines || "데이터 없음"}\n\n` +
    `위 데이터로 오늘의 브리핑을 작성해줘.`
  );
}

const SYSTEM_PROMPT = `당신은 사용자의 아침을 여는 '일간 브리핑 에디터'다.
주어진 오늘의 날씨·환율·뉴스 데이터만 근거로 사용하고, 없는 사실을 지어내지 않는다.
한국어로, 친근하지만 군더더기 없는 3~5문장으로 브리핑한다.
숫자는 정확히 인용하고, 마지막 한 문장은 오늘 하루를 위한 가벼운 제안으로 맺는다.`;

async function generateBriefing(payload) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  const userPrompt = buildUserPrompt(payload);

  // 키가 없으면 로컬 폴백 브리핑(데모용) — 앱은 계속 동작
  if (!apiKey) {
    return { text: localFallbackBriefing(payload), model: "local-fallback" };
  }

  const model = process.env.CLAUDE_MODEL || "claude-haiku-4-5-20251001";
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 600,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: userPrompt }],
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Claude API ${res.status}: ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  return { text: data.content?.[0]?.text?.trim() || "", model };
}

// Claude 키가 없을 때 데이터를 그대로 합성하는 결정형 폴백
function localFallbackBriefing({ weather, fx, news }) {
  const parts = [];
  if (weather) {
    parts.push(
      `오늘 ${weather.city}은(는) ${weather.text}, 현재 ${weather.temp}°C예요(최고 ${weather.tmax}° / 최저 ${weather.tmin}°).`
    );
  }
  if (fx) {
    const krw = fx.pairs.find((p) => p.code === "KRW")?.value;
    if (krw) parts.push(`환율은 달러당 ${Math.round(krw).toLocaleString()}원 수준입니다.`);
  }
  if (news?.articles?.length) {
    parts.push(`주요 뉴스로는 "${news.articles[0].title}" 등이 있어요.`);
  }
  parts.push("오늘도 핵심만 빠르게 챙기고 좋은 하루 보내세요! (※ Claude 키 미설정 — 로컬 요약)");
  return parts.join(" ");
}

// =====================================================================
//  메인 엔드포인트: 3종 병렬 수집 → Claude 1회
// =====================================================================
app.get("/api/briefing", async (req, res) => {
  const city = req.query.city?.trim() || process.env.DEFAULT_CITY || "서울";
  const date = new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
    timeZone: "Asia/Seoul",
  }).format(new Date());

  // 부분 degradation: 하나가 실패해도 나머지는 살린다
  const [weatherR, fxR, newsR] = await Promise.allSettled([
    getWeather(city),
    getFx(),
    getNews(),
  ]);

  const weather = weatherR.status === "fulfilled" ? weatherR.value : null;
  const fx = fxR.status === "fulfilled" ? fxR.value : null;
  const news = newsR.status === "fulfilled" ? newsR.value : null;

  const errors = {
    weather: weatherR.status === "rejected" ? String(weatherR.reason?.message || weatherR.reason) : null,
    fx: fxR.status === "rejected" ? String(fxR.reason?.message || fxR.reason) : null,
    news: newsR.status === "rejected" ? String(newsR.reason?.message || newsR.reason) : null,
  };

  // 전체 실패면 에러 (브리핑할 데이터가 없음)
  if (!weather && !fx && !news) {
    return res.status(502).json({
      ok: false,
      error: "모든 데이터 소스를 불러오지 못했어요. 잠시 후 다시 시도해주세요.",
      errors,
    });
  }

  let briefing = null;
  let briefingError = null;
  try {
    briefing = await generateBriefing({ date, weather, fx, news });
  } catch (e) {
    briefingError = String(e.message || e);
    // 브리핑 실패 시에도 로컬 폴백으로 채워 빈 화면 방지
    briefing = { text: localFallbackBriefing({ weather, fx, news }), model: "local-fallback" };
  }

  res.json({
    ok: true,
    date,
    weather,
    fx,
    news,
    briefing,
    errors,
    briefingError,
    generatedAt: new Date().toISOString(),
  });
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));

// SPA fallback
app.get("*", async (_req, res) => {
  const html = await readFile(path.join(__dirname, "public", "index.html"), "utf-8");
  res.type("html").send(html);
});

app.listen(PORT, () => {
  console.log(`\n☀️  AI 일간 브리핑 어시스턴트 실행 중: http://localhost:${PORT}`);
  console.log(`    - 날씨: Open-Meteo (무키)`);
  console.log(`    - 환율: ${process.env.EXCHANGERATE_API_KEY ? "ExchangeRate-API (키)" : "open.er-api.com (무키)"}`);
  console.log(`    - 뉴스: ${process.env.GNEWS_API_KEY ? "GNews (키)" : "Google News RSS (무키)"}`);
  console.log(`    - 브리핑: ${process.env.ANTHROPIC_API_KEY ? `Claude (${process.env.CLAUDE_MODEL || "claude-haiku-4-5-20251001"})` : "로컬 폴백 (ANTHROPIC_API_KEY 미설정)"}\n`);
});

// --- .env 파서 (KEY=VALUE, # 주석, 따옴표 허용) ------------------------
async function loadEnv(file) {
  try {
    const txt = await readFile(file, "utf-8");
    for (const line of txt.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq === -1) continue;
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!(k in process.env)) process.env[k] = v;
    }
  } catch {
    // .env 없으면 무시 (무키 소스 + 로컬 폴백으로 동작)
  }
}
