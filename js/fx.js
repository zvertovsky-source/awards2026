// Эффекты темы: parallax, плавное появление, стрелки слайдера победителей
(() => {
  const layers = [...document.querySelectorAll("[data-speed]")];
  let y = 0, busy = false;
  const move = () => {
    busy = false;
    layers.forEach((e) => {
      e.style.transform = `translate3d(0,${-y * e.dataset.speed}px,0)`;
      if (e.hasAttribute("data-fade")) e.style.opacity = Math.min(1, y / (innerHeight * 0.6));
    });
  };
  addEventListener("scroll", () => { y = scrollY; if (!busy) { busy = true; requestAnimationFrame(move); } }, { passive: true });

  const route = () => { const h = location.hash; document.body.dataset.route = h.startsWith("#/n/") ? "nom" : h === "#/results" ? "res" : "home"; };
  addEventListener("hashchange", route); route();

  const io = "IntersectionObserver" in window
    ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.05 })
    : null;
  const mark = () => document.querySelectorAll(".hero,.grid>.card,.nom-head,.cand,.card.result,.ticket-sec>*").forEach((e) => {
    if (e.dataset.rv) return;
    e.dataset.rv = 1; e.classList.add("rv");
    io ? io.observe(e) : e.classList.add("in");
    setTimeout(() => e.classList.add("in"), 1500); // страховка: контент не останется невидимым
  });
  const arrows = () => {
    const r = document.querySelector(".results");
    if (!r || r.dataset.ar) return;
    r.dataset.ar = 1;
    const w = document.createElement("div"); w.className = "arrows";
    [["Назад", -1], ["Вперёд", 1]].forEach(([l, d]) => {
      const b = document.createElement("button"); b.className = "btn small"; b.setAttribute("aria-label", l);
      b.onclick = () => r.scrollBy({ left: d * r.clientWidth * 0.8, behavior: "smooth" }); w.append(b);
    });
    r.after(w);
  };
  new MutationObserver(() => { mark(); arrows(); }).observe(document.getElementById("app"), { childList: true, subtree: true });
  mark();
})();
