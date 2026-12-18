// Единый клиент Supabase для сайта и админки
const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.APP_CONFIG;

if (SUPABASE_URL.includes("YOUR-PROJECT") || SUPABASE_ANON_KEY.startsWith("YOUR-")) {
  document.addEventListener("DOMContentLoaded", () => {
    const main = document.getElementById("app");
    if (main) main.innerHTML =
      '<p class="notice err">Не настроено подключение к Supabase. Откройте <b>js/config.js</b> и вставьте URL проекта и публичный ключ.</p>';
  });
}

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
