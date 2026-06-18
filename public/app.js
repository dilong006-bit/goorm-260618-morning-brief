// =====================================================================
//  프론트엔드 — /api/briefing 만 호출(키는 절대 보지 않음)
//  상태: loading(skeleton) → success / 부분 degradation / 전체 error
// =====================================================================

const $ = (sel) => document.querySelector(sel);

const els = {
  date: $("#header-date"),
  city: $("#city-input"),
  refresh: $("#refresh-btn"),
  heroBody: $("#hero-body"),
  heroUpdated: $("#hero-updated"),
  briefModel: $("#brief-model"),
  cardWeather: $("#card-weather"),
  cardFx: $("#card-fx"),
  cardNews: $("#card-news"),
  errorBanner: $("#error-banner"),
  errorBannerMsg: $("#error-banner-msg"),
};

const skel = (n = 3, withNum = false) =>
  (withNum ? '<div class="skel skel--num"></div>' : "") +
  Array.from({ length: n })
    .map((_, i) => `<div class="skel skel--line${i === n - 1 ? " short" : ""}"></div>`)
    .join("");

function setLoading(on) {
  els.refresh.disabled = on;
  els.refresh.classList.toggle("is-loading", on);
  if (on) {
    els.errorBanner.hidden = true;
    els.heroBody.innerHTML = skel(3);
    els.cardWeather.querySelector(".card__body").innerHTML = skel(2, true);
    els.cardFx.querySelector(".card__body").innerHTML = skel(2, true);
    els.cardNews.querySelector(".card__body").innerHTML = skel(3);
    [els.cardWeather, els.cardFx, els.cardNews].forEach((c) =>
      c.classList.remove("card--failed")
    );
  }
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

// ── 렌더러들 ─────────────────────────────────────────
function renderHero(briefing) {
  const text = briefing?.text || "브리핑을 생성하지 못했어요.";
  els.heroBody.innerHTML = text
    .split(/\n+/)
    .filter(Boolean)
    .map((p) => `<p>${esc(p)}</p>`)
    .join("");
  const isLocal = briefing?.model === "local-fallback";
  els.briefModel.textContent = isLocal ? "로컬 요약" : "AI 브리핑";
  els.briefModel.title = isLocal
    ? "ANTHROPIC_API_KEY 미설정 — 데이터 기반 로컬 요약"
    : `생성 모델: ${briefing?.model || "Claude"}`;
}

function renderWeather(card, w, err) {
  const body = card.querySelector(".card__body");
  if (!w) return renderCardError(card, "날씨", err);
  card.classList.remove("card--failed");
  card.querySelector(".card__icon").textContent = w.icon || "🌤️";
  body.innerHTML = `
    <div class="weather__main">
      <span class="weather__temp">${w.temp}°</span>
      <span class="weather__text">${esc(w.text)}</span>
    </div>
    <div class="weather__minmax">최고 ${w.tmax}° · 최저 ${w.tmin}°</div>
    <div class="weather__meta">${esc(w.city)} · 습도 ${w.humidity ?? "?"}% · 바람 ${w.wind ?? "?"}km/h</div>
  `;
}

function renderFx(card, fx, err) {
  const body = card.querySelector(".card__body");
  if (!fx) return renderCardError(card, "환율", err);
  card.classList.remove("card--failed");
  const fmt = (p) =>
    p.code === "KRW"
      ? Math.round(p.value).toLocaleString("ko-KR")
      : p.value.toFixed(p.code === "JPY" ? 2 : 4);
  body.innerHTML = fx.pairs
    .map(
      (p) => `
      <div class="fx-row">
        <span class="fx-row__code">USD → ${p.code}</span>
        <span class="fx-row__val">${p.symbol}${fmt(p)}</span>
      </div>`
    )
    .join("");
}

function renderNews(card, news, err) {
  const body = card.querySelector(".card__body");
  if (!news?.articles?.length) return renderCardError(card, "헤드라인", err);
  card.classList.remove("card--failed");
  body.innerHTML = `
    <ul class="news-list">
      ${news.articles
        .map(
          (a) => `
        <li>
          <span class="dot" aria-hidden="true">•</span>
          <span>
            <a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.title)}</a>
            ${a.source ? `<span class="news-source"> · ${esc(a.source)}</span>` : ""}
          </span>
        </li>`
        )
        .join("")}
    </ul>`;
}

// 부분 실패: 해당 카드만 메시지 + 재시도 (나머지는 정상)
function renderCardError(card, label, err) {
  card.classList.add("card--failed");
  const body = card.querySelector(".card__body");
  body.innerHTML = `
    <div class="card__error">
      <strong>데이터를 불러오지 못했어요</strong>
      ${esc(err || `${label} 정보를 가져오지 못했습니다.`)}
    </div>
    <button class="btn btn--ghost" type="button" data-retry>다시 시도</button>`;
}

function showErrorBanner(msg) {
  els.errorBannerMsg.textContent = msg;
  els.errorBanner.hidden = false;
}

// ── 데이터 로드 ──────────────────────────────────────
async function load() {
  setLoading(true);
  const city = els.city.value.trim() || "서울";
  try {
    const res = await fetch(`/api/briefing?city=${encodeURIComponent(city)}`);
    const data = await res.json();

    if (!data.ok) {
      els.heroBody.innerHTML = `<p>${esc(data.error || "브리핑을 불러오지 못했어요.")}</p>`;
      showErrorBanner(data.error || "데이터를 불러오지 못했어요.");
      [els.cardWeather, els.cardFx, els.cardNews].forEach((c) =>
        renderCardError(c, "데이터", null)
      );
      return;
    }

    els.date.textContent = data.date;
    renderHero(data.briefing);
    renderWeather(els.cardWeather, data.weather, data.errors?.weather);
    renderFx(els.cardFx, data.fx, data.errors?.fx);
    renderNews(els.cardNews, data.news, data.errors?.news);

    const t = new Date(data.generatedAt);
    els.heroUpdated.textContent = `갱신 ${t.toLocaleTimeString("ko-KR", {
      hour: "2-digit",
      minute: "2-digit",
    })}`;

    // 부분 실패가 있으면 안내 배너 (전체는 정상)
    const failed = Object.entries(data.errors || {})
      .filter(([, v]) => v)
      .map(([k]) => ({ weather: "날씨", fx: "환율", news: "뉴스" }[k]));
    if (failed.length) {
      showErrorBanner(`일부 데이터(${failed.join(", ")})를 불러오지 못했어요. 나머지는 정상 표시됩니다.`);
    }
  } catch (e) {
    els.heroBody.innerHTML = `<p>네트워크 오류로 브리핑을 불러오지 못했어요.</p>`;
    showErrorBanner("네트워크 오류 · 다시 시도해주세요.");
  } finally {
    setLoading(false);
  }
}

// ── 이벤트 ───────────────────────────────────────────
els.refresh.addEventListener("click", load);
els.city.addEventListener("keydown", (e) => {
  if (e.key === "Enter") load();
});
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-retry]")) load();
});

// 첫 진입 시 자동 로드
load();
