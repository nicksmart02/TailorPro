// =============================================================
// TAILORFLOW — Navigation : barre latérale, barre haute et basse (mobile)
// =============================================================
import { logout } from "./auth.js";
import { icon, hydrateIcons } from "./icons.js";
import { escapeHtml, daysUntil, initials } from "./utils.js";
import { TRIAL_WARNING_DAYS } from "./config.js";

const ROLE_LABELS = {
  admin: "Administrateur",
  couturier: "Couturier",
  client: "Client",
  employee: "Couturier",
  accountant: "Couturier",
  pending: "Nouveau compte",
};

/**
 * Navigation de l'espace couturier.
 * @param {object} profile - profil enrichi par requireAuth()
 * @param {string} activePage - clé de la page active
 */
export function renderNav(profile, activePage) {
  const sub = profile.subscription;
  let badge = "";
  if (!profile.isPlatformOwner && sub?.status === "trial" && sub.has_access) {
    const days = daysUntil(sub.trial_ends_at);
    badge = `<a class="nav-trial-badge ${days <= TRIAL_WARNING_DAYS ? "nav-trial-badge-urgent" : ""}" href="subscription.html">${icon("star")} Essai gratuit : ${days} j</a>`;
  }

  mountNav({
    establishment: profile.establishment_name || "Mon atelier",
    groups: [
      { links: [{ key: "dashboard", href: "dashboard.html", label: "Tableau de bord", icon: "home" }] },
      {
        title: "Atelier",
        links: [
          { key: "clients", href: "clients.html", label: "Clients", icon: "users" },
          { key: "orders", href: "orders.html", label: "Commandes", icon: "scissors" },
          { key: "planning", href: "planning.html", label: "Planning", icon: "calendar" },
          { key: "garments", href: "garment-types.html", label: "Types de vêtements", icon: "ruler" },
        ],
      },
      {
        title: "Argent",
        links: [
          { key: "invoices", href: "invoices.html", label: "Facturation", icon: "receipt" },
          { key: "reports", href: "reports.html", label: "Rapports", icon: "chart" },
        ],
      },
      {
        title: "Vitrine",
        links: [
          { key: "catalog", href: "catalog-manage.html", label: "Mon catalogue", icon: "grid" },
          { key: "marketplace", href: "marketplace.html", label: "Marketplace", icon: "store" },
        ],
      },
      {
        title: "Compte",
        links: [
          ...(profile.isPlatformOwner ? [] : [{ key: "subscription", href: "subscription.html", label: "Abonnement", icon: "wallet" }]),
          { key: "settings", href: "settings.html", label: profile.isPlatformOwner ? "Administration" : "Paramètres", icon: "settings" },
          { key: "help", href: "aide.html", label: "Aide", icon: "help" },
        ],
      },
    ],
    bottom: [
      { key: "dashboard", href: "dashboard.html", label: "Accueil", icon: "home" },
      { key: "clients", href: "clients.html", label: "Clients", icon: "users" },
      { key: "new", href: "orders.html?new=1", label: "Commande", icon: "plus", add: true },
      { key: "planning", href: "planning.html", label: "Planning", icon: "calendar" },
    ],
    activePage,
    userName: profile.full_name,
    roleLabel: profile.isPlatformOwner ? "Propriétaire" : ROLE_LABELS[profile.role] || profile.role,
    badge,
  });
}

/** Navigation du portail client (portail + marketplace). */
export function renderClientNav(profile, activePage) {
  mountNav({
    establishment: "Espace client",
    groups: [
      {
        links: [
          { key: "portal", href: "client-portal.html", label: "Mon espace", icon: "home" },
          { key: "marketplace", href: "marketplace.html", label: "Découvrir des couturiers", icon: "store" },
          { key: "help", href: "aide.html#clients", label: "Aide", icon: "help" },
        ],
      },
    ],
    bottom: [
      { key: "portal", href: "client-portal.html", label: "Mon espace", icon: "home" },
      { key: "marketplace", href: "marketplace.html", label: "Couturiers", icon: "store" },
    ],
    activePage,
    userName: profile.full_name,
    roleLabel: ROLE_LABELS.client,
    badge: "",
  });
}

function mountNav({ establishment, groups, bottom, activePage, userName, roleLabel, badge }) {
  const nav = document.getElementById("app-nav");
  if (!nav) return;
  const home = groups[0].links[0].href;
  const current = (key) => (key === activePage ? 'class="active" aria-current="page"' : "");

  nav.innerHTML = `
    <a class="skip-link" href="#main">Aller au contenu</a>
    <div class="topbar">
      <a href="${home}" aria-label="TailorFlow, accueil"><img src="assets/img/logo-blanc.svg" alt="TailorFlow" /></a>
      <span class="topbar-title">${escapeHtml(establishment)}</span>
    </div>
    <button class="sidebar-backdrop" id="sidebar-backdrop" type="button" aria-label="Fermer le menu"></button>
    <div class="sidebar" id="sidebar">
      <a class="sidebar-brand" href="${home}" aria-label="TailorFlow, accueil"><img src="assets/img/logo-blanc.svg" alt="TailorFlow" /></a>
      <div class="sidebar-establishment">${icon("scissors")}<span>${escapeHtml(establishment)}</span></div>
      <ul class="sidebar-links">
        ${groups
          .map(
            (g) =>
              (g.title ? `<li class="sidebar-group">${escapeHtml(g.title)}</li>` : "") +
              g.links.map((l) => `<li><a href="${l.href}" ${current(l.key)}>${icon(l.icon)} ${escapeHtml(l.label)}</a></li>`).join("")
          )
          .join("")}
      </ul>
      <div class="sidebar-footer">
        ${badge}
        <div class="sidebar-user">
          <span class="avatar avatar-dark" aria-hidden="true">${escapeHtml(initials(userName))}</span>
          <div>
            <div class="sidebar-user-name">${escapeHtml(userName || "")}</div>
            <div class="sidebar-user-role">${escapeHtml(roleLabel || "")}</div>
          </div>
        </div>
        <button id="logout-btn" class="btn-logout" type="button">${icon("logout")} Déconnexion</button>
      </div>
    </div>
    <div class="bottom-nav">
      ${bottom
        .map((l) => `<a href="${l.href}" class="${l.add ? "bottom-nav-add" : ""} ${l.key === activePage ? "active" : ""}" ${l.key === activePage ? 'aria-current="page"' : ""}>${icon(l.icon)}${escapeHtml(l.label)}</a>`)
        .join("")}
      <button id="nav-toggle" type="button" aria-expanded="false" aria-controls="sidebar">${icon("menu")}Menu</button>
    </div>`;

  document.querySelector("main")?.setAttribute("id", "main");
  hydrateIcons();

  document.getElementById("logout-btn").addEventListener("click", logout);
  const toggle = document.getElementById("nav-toggle");
  const setOpen = (open) => {
    document.body.classList.toggle("drawer-active", open);
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle.addEventListener("click", () => setOpen(!document.body.classList.contains("drawer-active")));
  document.getElementById("sidebar-backdrop").addEventListener("click", () => setOpen(false));
  if (!mountNav.keyBound) {
    mountNav.keyBound = true;
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") document.body.classList.remove("drawer-active");
    });
  }
  nav.querySelector(".sidebar-links .active")?.scrollIntoView({ block: "nearest" });
}
