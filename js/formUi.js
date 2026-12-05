// =============================================================
// TAILORFLOW — Pages d'accès : bouton « afficher le mot de passe »
// =============================================================
import { icon } from "./icons.js";

document.querySelectorAll('input[type="password"]').forEach((input) => {
  const wrapper = document.createElement("div");
  wrapper.className = "password-field";
  input.replaceWith(wrapper);
  wrapper.appendChild(input);

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "password-toggle";
  btn.innerHTML = icon("eye");
  btn.setAttribute("aria-label", "Afficher le mot de passe");
  btn.addEventListener("click", () => {
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.setAttribute("aria-label", show ? "Masquer le mot de passe" : "Afficher le mot de passe");
    btn.setAttribute("aria-pressed", String(show));
  });
  wrapper.appendChild(btn);
});
