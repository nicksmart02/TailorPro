// =============================================================
// TAILORFLOW — Pages publiques (accueil, aide, pages légales)
// =============================================================
import "./icons.js";
import "./pwa.js";
import { SUPPORT } from "./config.js";

// Lien de confirmation d'email arrivé sur l'accueil : l'espace prend le relais.
if (/[#&](access_token|error_description)=/.test(window.location.hash) || /[?&]code=/.test(window.location.search)) {
  window.location.replace(`app.html${window.location.search}${window.location.hash}`);
}

// Visiteur déjà connecté : accès direct à son espace.
const session = await window.supabase?.createClient
  ? await import("./supabaseClient.js").then(({ supabase }) => supabase.auth.getSession()).then(({ data }) => data.session).catch(() => null)
  : null;
if (session) {
  document.querySelectorAll("[data-session-link]").forEach((a) => {
    a.href = "app.html";
    a.textContent = "Mon espace";
  });
  document.querySelectorAll("[data-signup-link]").forEach((a) => {
    a.href = "app.html";
    a.textContent = "Ouvrir TailorFlow";
  });
}

// Contact du support (js/config.js) : affiché seulement s'il est renseigné.
const contact = document.getElementById("footer-contact");
const links = [];
if (SUPPORT.whatsapp) links.push([`https://wa.me/${encodeURIComponent(SUPPORT.whatsapp)}`, "WhatsApp"]);
if (SUPPORT.email) links.push([`mailto:${SUPPORT.email}`, SUPPORT.email]);
for (const [href, label] of links) {
  const a = document.createElement("a");
  a.href = href;
  a.textContent = label;
  a.style.marginLeft = contact.childElementCount ? "28px" : "0";
  contact.append(a);
}
