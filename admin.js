// =====================================================================
//  Админка: вход, номинации, участники, коды, запуск/завершение голосования.
//  Права проверяются на сервере (RLS + is_admin()); этот файл — только интерфейс.
//  Промежуточных результатов здесь нет: видны лишь количества проголосовавших.
// =====================================================================

const app = $("#app");
let S = { settings: null, noms: [], cands: [], ov: { codes: [], per_nomination: [] }, newCodes: null };

const STATUS = { draft: "Черновик", open: "Голосование идёт", closed: "Завершено" };

// ---------- Вход ----------

async function boot() {
  const { data: { session } } = await db.auth.getSession();
  session ? enter() : showLogin();
}

function showLogin(msg = "") {
  $("#logoutBtn").hidden = true;
  app.innerHTML = `
    <form class="panel login" id="loginForm">
      <h2>Вход для организатора</h2>
      ${msg ? `<p class="notice err">${esc(msg)}</p>` : ""}
      <input type="email" name="email" placeholder="Email" autocomplete="username" required>
      <input type="password" name="password" placeholder="Пароль" autocomplete="current-password" required>
      <button class="btn primary" type="submit">Войти</button>
    </form>`;
  $("#loginForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const { error } = await db.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value });
    if (error) return toast("Неверный email или пароль", "err");
    enter();
  };
}

async function enter() {
  const { data: ok } = await db.rpc("is_admin");
  if (!ok) {
    await db.auth.signOut();
    return showLogin("У этого аккаунта нет прав администратора.");
  }
  $("#logoutBtn").hidden = false;
  await load();
  render();
}

// ---------- Загрузка данных ----------

async function load() {
  const [s, n, c, o] = await Promise.all([
    db.from("settings").select("*").eq("id", 1).single(),
    db.from("nominations").select("*").order("sort_order").order("created_at"),
    db.from("candidates").select("*").order("sort_order").order("created_at"),
    db.rpc("admin_overview"),
  ]);
  const err = s.error || n.error || c.error || o.error;
  if (err) toast(errText(err), "err");
  S = { ...S, settings: s.data, noms: n.data || [], cands: c.data || [], ov: o.data || { codes: [], per_nomination: [] } };
}

// Выполнить запрос, показать результат, обновить экран
async function run(promise, okMsg) {
  const { error } = await promise;
  if (error) return toast(errText(error), "err");
  if (okMsg) toast(okMsg);
  await load();
  render();
}

// ---------- Отрисовка ----------

function render() {
  const st = S.settings.status;
  const totalCodes = S.ov.codes.length;

  app.innerHTML = `
    <section class="panel">
      <h2>Статус голосования</h2>
      <p>Сейчас: <span class="sticker ${st}">${STATUS[st]}</span></p>
      ${st === "draft" ? '<p class="muted">Добавьте номинации, участников и раздайте коды — потом откройте голосование.</p><button class="btn primary" data-act="status" data-v="open">Открыть голосование</button>' : ""}
      ${st === "open" ? '<p class="muted">Результаты скрыты от всех, включая вас. После завершения они появятся на сайте, и вернуть голосование будет нельзя.</p><button class="btn danger" data-act="status" data-v="closed">Завершить и показать победителей</button>' : ""}
      ${st === "closed" ? '<p class="muted">Голосование завершено, победители опубликованы.</p>' : ""}
    </section>

    <section class="panel">
      <h2>Название премии</h2>
      <div class="row">
        <input type="text" data-s="title" value="${esc(S.settings.title)}" maxlength="80" aria-label="Название">
        <input type="text" data-s="subtitle" value="${esc(S.settings.subtitle)}" maxlength="140" aria-label="Подзаголовок">
        <button class="btn" data-act="saveSettings">Сохранить</button>
      </div>
    </section>

    <section class="panel">
      <h2>Номинации</h2>
      ${S.noms.length === 0 ? '<p class="muted">Пока нет ни одной номинации.</p>' : S.noms.map(nomPanel).join("")}
      <h3 style="font-size:1rem;margin:20px 0 10px">Новая номинация</h3>
      <div class="row" id="newNom">
        <input type="text" class="emoji-in" data-n="emoji" value="🏆" maxlength="8" aria-label="Эмодзи">
        <input type="text" data-n="title" placeholder="Название, например «Мем года»" maxlength="100" aria-label="Название номинации">
        <input type="text" data-n="description" placeholder="Короткое описание" maxlength="300" aria-label="Описание">
        <button class="btn primary" data-act="addNom">Добавить</button>
      </div>
    </section>

    <section class="panel">
      <h2>Коды участников</h2>
      <p class="muted">Каждому другу — свой код. Впишите имена по одному в строке (их видите только вы, они нужны, чтобы понимать, кто ещё не проголосовал). Коды показываются один раз: в базе хранится только их хеш.</p>
      <textarea id="labels" placeholder="Аня&#10;Миша&#10;Даша"></textarea>
      <div class="row" style="margin-top:10px">
        <label class="chk">Или просто количество кодов: <input type="number" id="anonCount" min="0" max="100" value="0" style="width:5em"></label>
        <button class="btn primary" data-act="genCodes">Создать коды</button>
      </div>
      ${S.newCodes ? newCodesBlock() : ""}
      <h3 style="font-size:1rem;margin:22px 0 10px">Кто сколько проголосовал (${totalCodes} ${plural(totalCodes, "код", "кода", "кодов")})</h3>
      ${totalCodes === 0 ? '<p class="muted">Кодов пока нет.</p>' : participationTable()}

    <section class="panel">
      <h2>Сброс голосования</h2>
      <p class="muted">Удаляет все голоса и отметки «проголосовал» и возвращает статус «Черновик», чтобы провести голосование заново. Номинации и участники остаются. Отменить это нельзя: если нужны итоги, сохраните их заранее.</p>
      <label class="chk"><input type="checkbox" id="resetCodes"> Удалить и коды участников (иначе старые коды продолжат работать)</label>
      <div class="row" style="margin-top:12px"><button class="btn danger" data-act="resetVoting">Сбросить голосование</button></div>
    </section>`;
}

function nomPanel(n) {
  const cs = S.cands.filter((c) => c.nomination_id === n.id);
  const cast = S.ov.per_nomination.find((x) => x.nomination_id === n.id)?.votes_cast ?? 0;
  return `
    <div class="nomcard" data-id="${esc(n.id)}">
      <div class="nomcard-head"><span>Проголосовали: ${cast} из ${S.ov.codes.length}</span></div>
      <div class="row">
        <input type="text" class="emoji-in" data-f="emoji" value="${esc(n.emoji)}" maxlength="8" aria-label="Эмодзи">
        <input type="text" data-f="title" value="${esc(n.title)}" maxlength="100" aria-label="Название">
        <label class="chk"><input type="checkbox" data-f="is_active" ${n.is_active ? "checked" : ""}> Показывать</label>
      </div>
      <div class="row"><input type="text" data-f="description" value="${esc(n.description)}" maxlength="300" placeholder="Описание" aria-label="Описание"></div>
      <ul class="chips">
        ${cs.map((c) => `<li>${esc(c.name)} <button data-act="delCand" data-cid="${esc(c.id)}" aria-label="Удалить ${esc(c.name)}">×</button></li>`).join("") || '<li style="border-style:dashed">Участников пока нет</li>'}
      </ul>
      <div class="row">
        <input type="text" data-cand placeholder="Имя нового участника" maxlength="100" aria-label="Новый участник">
        <button class="btn small" data-act="addCand">Добавить участника</button>
      </div>
      <div class="row">
        <button class="btn small primary" data-act="saveNom">Сохранить</button>
        <button class="btn small danger" data-act="delNom">Удалить номинацию</button>
      </div>
    </div>`;
}

function newCodesBlock() {
  return `
    <div class="notice ok" style="margin-top:16px">
      <b>Новые коды — сохраните их сейчас, потом их не показать.</b>
      <div class="table-wrap"><table>
        ${S.newCodes.map((c) => `<tr><td>${esc(c.out_label) || "—"}</td><td><code>${esc(c.out_code)}</code></td></tr>`).join("")}
      </table></div>
      <div class="row" style="margin:10px 0 0"><button class="btn small" data-act="copyCodes">Скопировать список</button></div>
    </div>`;
}

function participationTable() {
  const active = S.noms.filter((n) => n.is_active).length;
  return `<div class="table-wrap"><table>
    <tr><th>Имя</th><th>Проголосовал в номинациях</th></tr>
    ${S.ov.codes.map((c) => `<tr><td>${esc(c.label) || "<i>без имени</i>"}</td><td>${c.votes_cast} из ${active}</td></tr>`).join("")}
  </table></div>`;
}

// ---------- Действия ----------

const fields = (root, sel) => Object.fromEntries([...root.querySelectorAll(sel)].map((el) => [el.dataset.f ?? el.dataset.n ?? el.dataset.s, el.type === "checkbox" ? el.checked : el.value.trim()]));

document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const act = btn.dataset.act;
  const card = btn.closest(".nomcard");
  const id = card?.dataset.id;

  switch (act) {
    case "logout":
      await db.auth.signOut(); S.newCodes = null; return showLogin();

    case "status": {
      const v = btn.dataset.v;
      const msg = v === "open" ? "Открыть голосование? Состав номинаций лучше уже не менять." : "Завершить голосование? Вернуть его будет нельзя.";
      if (!confirm(msg)) return;
      return run(db.from("settings").update({ status: v }).eq("id", 1), v === "open" ? "Голосование открыто" : "Голосование завершено");
    }

    case "saveSettings": {
      const f = fields(app, "[data-s]");
      if (!f.title) return toast("Введите название", "err");
      return run(db.from("settings").update({ title: f.title, subtitle: f.subtitle }).eq("id", 1), "Сохранено");
    }

    case "addNom": {
      const f = fields($("#newNom"), "[data-n]");
      if (!f.title) return toast("Введите название номинации", "err");
      const sort = Math.max(0, ...S.noms.map((n) => n.sort_order)) + 1;
      return run(db.from("nominations").insert({ title: f.title, description: f.description, emoji: f.emoji || "🏆", sort_order: sort }), "Номинация добавлена");
    }

    case "saveNom": {
      const f = fields(card, "[data-f]");
      if (!f.title) return toast("Название не может быть пустым", "err");
      return run(db.from("nominations").update(f).eq("id", id), "Сохранено");
    }

    case "delNom":
      if (!confirm("Удалить номинацию вместе с участниками?")) return;
      return run(db.from("nominations").delete().eq("id", id), "Номинация удалена");

    case "addCand": {
      const input = card.querySelector("[data-cand]");
      const name = input.value.trim();
      if (!name) return toast("Введите имя участника", "err");
      const sort = Math.max(0, ...S.cands.filter((c) => c.nomination_id === id).map((c) => c.sort_order)) + 1;
      return run(db.from("candidates").insert({ nomination_id: id, name, sort_order: sort }), "Участник добавлен");
    }

    case "delCand":
      return run(db.from("candidates").delete().eq("id", btn.dataset.cid), "Участник удалён");

    case "resetVoting": {
      const delCodes = $("#resetCodes").checked;
      if (!confirm("Удалить ВСЕ голоса" + (delCodes ? " и все коды участников" : "") + "? Это нельзя отменить.")) return;
      if (prompt("Для подтверждения введите слово СБРОС") !== "СБРОС") return toast("Сброс отменён", "err");
      const { error } = await db.rpc("admin_reset_voting", { p_delete_codes: delCodes });
      if (error) return toast(errText(error), "err");
      S.newCodes = null;
      toast("Голосование сброшено. Можно начинать заново.");
      await load();
      return render();
    }

    case "genCodes": {
      const labels = $("#labels").value.split("\n").map((s) => s.trim()).filter(Boolean);
      const extra = Math.max(0, Math.min(100, parseInt($("#anonCount").value, 10) || 0));
      const all = [...labels, ...Array(extra).fill("")];
      if (!all.length) return toast("Впишите имена или укажите количество кодов", "err");
      const { data, error } = await db.rpc("admin_generate_codes", { p_labels: all });
      if (error) return toast(errText(error), "err");
      S.newCodes = data;
      await load();
      return render();
    }

    case "copyCodes": {
      const text = S.newCodes.map((c) => `${c.out_label ? c.out_label + ": " : ""}${c.out_code}`).join("\n");
      try { await navigator.clipboard.writeText(text); toast("Скопировано"); }
      catch { toast("Не удалось скопировать — выделите коды вручную", "err"); }
      return;
    }
  }
});

boot();
