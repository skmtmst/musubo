import glb from "./musubon.glb";
document.querySelectorAll(".copy").forEach((sec) => {
  const h = sec.querySelector("h1,h2"), lines = sec.dataset.h.split("|"); let n = 0;
  h.textContent = ""; // スクリプトなしでも読めるよう、文はHTMLに入れてある。動かすときだけ1文字ずつに分ける
  h.setAttribute("aria-label", lines.join(""));
  lines.forEach((line) => {
    const ln = document.createElement("span"); ln.className = "ln"; ln.setAttribute("aria-hidden", "true"); h.appendChild(ln);
    [...line].forEach((ch) => { const s = document.createElement("span"); s.className = "ch"; s.textContent = ch; s.style.transitionDelay = `${0.1 + n * 0.035}s`; ln.appendChild(s); n++; });
  });
});
if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
  document.body.classList.add("nogl"); document.getElementById("loading").hidden = true;
} else {
  window.__GLB = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
  import("./app.js");
}
