// Защита от XSS: всё, что приходит из базы, экранируем перед вставкой в HTML
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const $ = (sel, root = document) => root.querySelector(sel);

function toast(message, type = "ok") {
  let box = $("#toasts");
  if (!box) {
    box = document.createElement("div");
    box.id = "toasts";
    box.setAttribute("role", "status");
    box.setAttribute("aria-live", "polite");
    document.body.append(box);
  }
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  box.append(el);
  setTimeout(() => el.remove(), 3800);
}

// Коды ошибок серверных функций → понятный текст
const ERROR_TEXTS = {
  voting_not_open: "Голосование сейчас закрыто.",
  invalid_code: "Код не подошёл. Проверьте, что вы ввели его без ошибок.",
  already_voted: "Вы уже проголосовали в этой номинации.",
  bad_candidate: "Такого варианта нет в этой номинации.",
  results_hidden: "Результаты появятся после завершения голосования.",
  forbidden: "Нет доступа.",
  "foreign key": "Нельзя удалить: за этот вариант уже есть голоса.",
};

function errText(error) {
  const msg = error?.message || "";
  for (const key in ERROR_TEXTS) if (msg.includes(key)) return ERROR_TEXTS[key];
  if (msg.includes("Голосование уже")) return msg;
  return "Что-то пошло не так. Попробуйте ещё раз.";
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}
