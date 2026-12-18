// =====================================================================
//  Публичная часть: номинации → голосование → результаты
// =====================================================================

const app = $("#app");
const CODE_KEY = "award_code";

const state = {
  settings: null,
  noms: [],
  cands: [],
  code: localStorage.getItem(CODE_KEY) || "",
  voted: new Set(), // id номинаций, где этот код уже голосовал (по данным сервера)
};

const STATUS_LABEL = { draft: "Скоро старт", open: "Голосование идёт", closed: "Голосование завершено" };

// ---------- Инициализация ----------

async function init() {
  app.innerHTML = '<div class="loader">Загружаем…</div>';

  const [s, n, c] = await Promise.all([
    db.from("settings").select("*").eq("id", 1).single(),
    db.from("nominations").select("*").order("sort_order").order("created_at"),
    db.from("candidates").select("*").order("sort_order").order("created_at"),
  ]);
  if (s.error || n.error || c.error) {
    app.innerHTML = '<p class="notice err">Не удалось загрузить данные. Обновите страницу.</p>';
    return;
  }
  state.settings = s.data;
  state.noms = n.data;
  state.cands = c.data;
  document.title = state.settings.title;

  if (state.code) await verifyCode(state.code, true);

  renderChrome();
  window.addEventListener("hashchange", route);
  route();
}

// ---------- Код участника ----------

async function verifyCode(code, silent = false) {
  const { data, error } = await db.rpc("check_code", { p_code: code });
  if (error) {
    if (!silent) toast(errText(error), "err");
    return false;
  }
  if (!data.valid) {
    if (!silent) toast(errText({ message: "invalid_code" }), "err");
    if (silent) clearCode();
    return false;
  }
  state.code = code;
  state.voted = new Set(data.voted);
  localStorage.setItem(CODE_KEY, code);
  return true;
}

function clearCode() {
  state.code = "";
  state.voted = new Set();
  localStorage.removeItem(CODE_KEY);
}

// Диалог ввода кода. Возвращает true, если код принят.
function askCode() {
  return new Promise((resolve) => {
    const dlg = $("#codeDialog"), form = $("#codeForm"), input = $("#codeInput");
    input.value = "";
    dlg.showModal();
    input.focus();

    const finish = (ok) => {
      form.onsubmit = null;
      dlg.oncancel = null;
      $("#codeCancel").onclick = null;
      dlg.close();
      resolve(ok);
    };

    form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = $("#codeSubmit");
      btn.disabled = true;
      const ok = await verifyCode(input.value.trim());
      btn.disabled = false;
      if (ok) {
        toast("Код принят. Можно голосовать!");
        renderChrome();
        finish(true);
      }
    };
    dlg.oncancel = (e) => { e.preventDefault(); finish(false); };
    $("#codeCancel").onclick = () => finish(false);
  });
}

// ---------- Шапка ----------

function renderChrome() {
  const { status } = state.settings;
  $("#brand").textContent = state.settings.title;
  const nav = $("#nav");
  nav.innerHTML = `
    <a class="btn small" href="#/">Номинации</a>
    ${status === "closed" ? '<a class="btn small primary" href="#/results">Победители</a>' : ""}
    ${status === "open"
      ? state.code
        ? '<button class="btn small" data-act="logout" title="Выйти из кода">Выйти</button>'
        : '<button class="btn small primary" data-act="code">Ввести код</button>'
      : ""}`;
}

// ---------- Роутинг ----------

function route() {
  const hash = location.hash.replace(/^#/, "") || "/";
  const [, page, id] = hash.split("/");
  window.scrollTo(0, 0);
  if (page === "n" && id) return viewNomination(id);
  if (page === "results") return viewResults();
  return viewHome();
}

// ---------- Главная ----------

function viewHome() {
  const { status, title, subtitle } = state.settings;
  const total = state.noms.length;
  const done = state.noms.filter((n) => state.voted.has(n.id)).length;

  let hint = "";
  if (status === "draft") hint = '<p class="notice">Голосование ещё не началось. Загляните позже: организатор откроет его, когда всё будет готово.</p>';
  if (status === "open" && !state.code) hint = '<p class="notice">Чтобы голосовать, введите личный код, который вам дал организатор.</p>';
  if (status === "open" && state.code) hint = `<p class="notice ok">Вы проголосовали в ${done} из ${total}. Выбирайте номинацию.</p>`;

  app.innerHTML = `
    <section class="hero">
      <span class="sticker ${status}">${STATUS_LABEL[status]}</span>
      <h1>${esc(title)}</h1>
      <p class="lead">${esc(subtitle)}</p>
      ${status === "closed" ? '<a class="btn primary" href="#/results">Смотреть победителей</a>' : ""}
    </section>
    ${hint}
    ${total === 0
      ? '<p class="notice">Номинации пока не добавлены.</p>'
      : `<div class="grid">${state.noms.map(nomCard).join("")}</div>`}`;
}

function nomCard(n) {
  const count = state.cands.filter((c) => c.nomination_id === n.id).length;
  const voted = state.voted.has(n.id);
  return `
    <a class="card nom ${voted ? "voted" : ""}" href="#/n/${esc(n.id)}">
      <span class="emoji" aria-hidden="true">${esc(n.emoji)}</span>
      <h3>${esc(n.title)}</h3>
      <p>${esc(n.description)}</p>
      <span class="meta">${count} ${plural(count, "участник", "участника", "участников")}${voted ? " · ✓ вы проголосовали" : ""}</span>
    </a>`;
}

// ---------- Номинация и голосование ----------

function viewNomination(id) {
  const n = state.noms.find((x) => x.id === id);
  if (!n) {
    app.innerHTML = '<a class="back" href="#/">← Все номинации</a><p class="notice err">Такой номинации нет.</p>';
    return;
  }
  const list = state.cands.filter((c) => c.nomination_id === id);
  const open = state.settings.status === "open";
  const voted = state.voted.has(id);
  const locked = voted || !open;

  const next = state.noms.find((x) => x.id !== id && !state.voted.has(x.id));
  let banner = "";
  if (voted) banner = `<p class="notice ok">✓ Ваш голос принят. Спасибо!</p>`;
  else if (state.settings.status === "draft") banner = '<p class="notice">Голосование ещё не началось.</p>';
  else if (state.settings.status === "closed") banner = '<p class="notice">Голосование завершено. <a href="#/results">Смотреть победителей</a></p>';

  app.innerHTML = `
    <a class="back" href="#/">← Все номинации</a>
    <header class="nom-head">
      <span class="emoji big" aria-hidden="true">${esc(n.emoji)}</span>
      <h2>${esc(n.title)}</h2>
      <p class="lead">${esc(n.description)}</p>
    </header>
    ${banner}
    <form id="voteForm">
      <fieldset class="cands" ${locked ? "disabled" : ""}>
        <legend class="sr">Выберите одного участника</legend>
        ${list.length === 0 ? '<p class="notice">В этой номинации пока нет участников.</p>' : ""}
        ${list.map((c) => `
          <label class="cand">
            <input type="radio" name="cand" value="${esc(c.id)}">
            <span class="cand-body"><b>${esc(c.name)}</b>${c.description ? `<small>${esc(c.description)}</small>` : ""}</span>
          </label>`).join("")}
      </fieldset>
      <div class="actions">
        ${open && !voted ? '<button class="btn primary" id="voteBtn" type="submit" disabled>Проголосовать</button>' : ""}
        ${voted && next ? `<a class="btn primary" href="#/n/${esc(next.id)}">Следующая номинация</a>` : ""}
      </div>
    </form>`;

  const form = $("#voteForm");
  form.addEventListener("change", () => {
    const btn = $("#voteBtn");
    if (btn) btn.disabled = !form.cand.value;
  });
  form.addEventListener("submit", (e) => { e.preventDefault(); submitVote(id, form.cand.value); });
}

async function submitVote(nominationId, candidateId) {
  if (!candidateId) return;
  if (!confirm("Голос нельзя будет изменить. Отправить?")) return;

  if (!state.code && !(await askCode())) return;
  if (state.voted.has(nominationId)) return viewNomination(nominationId);

  const btn = $("#voteBtn");
  if (btn) btn.disabled = true;

  const { error } = await db.rpc("cast_vote", {
    p_code: state.code,
    p_nomination_id: nominationId,
    p_candidate_id: candidateId,
  });

  if (error) {
    toast(errText(error), "err");
    if (error.message.includes("already_voted")) { state.voted.add(nominationId); viewNomination(nominationId); }
    else if (error.message.includes("invalid_code")) { clearCode(); renderChrome(); if (btn) btn.disabled = false; }
    else if (btn) btn.disabled = false;
    return;
  }

  state.voted.add(nominationId);
  toast("Ваш голос принят!");
  viewNomination(nominationId);
}

// ---------- Результаты ----------

async function viewResults() {
  app.innerHTML = '<div class="loader">Считаем голоса…</div>';
  const { data, error } = await db.rpc("get_results");
  if (error) {
    app.innerHTML = `<a class="back" href="#/">← Все номинации</a><p class="notice err">${esc(errText(error))}</p>`;
    return;
  }

  const groups = [];
  for (const row of data) {
    let g = groups.find((x) => x.id === row.nom_id);
    if (!g) groups.push((g = { id: row.nom_id, title: row.nom_title, emoji: row.nom_emoji, rows: [] }));
    g.rows.push(row);
  }

  app.innerHTML = `
    <a class="back" href="#/">← Все номинации</a>
    <header class="nom-head"><h2>Победители</h2><p class="lead">${esc(state.settings.title)}</p></header>
    <div class="results">${groups.map(resultBlock).join("")}</div>`;
}

function resultBlock(g) {
  const winners = g.rows.filter((r) => r.is_winner);
  const max = Math.max(...g.rows.map((r) => Number(r.votes)), 1);
  const winnerHtml = winners.length
    ? `<div class="winner"><span aria-hidden="true">🏆</span><div><b>${winners.map((w) => esc(w.cand_name)).join(" и ")}</b>
         <small>${winners.length > 1 ? "делят победу · " : ""}${Number(winners[0].votes)} ${plural(Number(winners[0].votes), "голос", "голоса", "голосов")}</small></div></div>`
    : '<p class="notice">Здесь никто не проголосовал.</p>';

  return `
    <section class="card result">
      <h3><span aria-hidden="true">${esc(g.emoji)}</span> ${esc(g.title)}</h3>
      ${winnerHtml}
      <ul class="bars">
        ${g.rows.map((r) => `
          <li class="${r.is_winner ? "top" : ""}">
            <span class="bar-name">${esc(r.cand_name)}</span>
            <span class="bar-track"><span class="bar-fill" style="width:${(Number(r.votes) / max) * 100}%"></span></span>
            <span class="bar-num">${Number(r.votes)}</span>
          </li>`).join("")}
      </ul>
    </section>`;
}

// ---------- Глобальные действия ----------

document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  if (el.dataset.act === "code") { if (await askCode()) route(); }
  if (el.dataset.act === "logout") { clearCode(); renderChrome(); route(); toast("Вы вышли. Введите код, чтобы голосовать снова."); }
});

init();
