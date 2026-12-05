// =============================================================
// TAILORFLOW — Tableau de bord
// =============================================================
import { supabase } from "./supabaseClient.js";
import { requireAuth } from "./auth.js";
import { renderNav } from "./nav.js";
import { icon } from "./icons.js";
import { renderRevenueChart } from "./chart.js";
import {
  formatMoney, formatDate, escapeHtml, orderStatusBadge, todayISO, agendaDateHtml,
  daysUntil, showToast, mapDbError, tableMessageRow, telHref, bindClickableRows, nameCell,
} from "./utils.js";
import { DELIVERY_ALERT_DAYS, TRIAL_WARNING_DAYS } from "./config.js";

const RECENT_LIMIT = 5;
const AGENDA_LIMIT = 8;
let currentProfile = null;

init();

async function init() {
  currentProfile = await requireAuth();
  if (!currentProfile) return;
  renderNav(currentProfile, "dashboard");

  const firstName = (currentProfile.full_name || "").split(" ")[0];
  document.getElementById("dashboard-title").textContent = firstName ? `Bonjour ${firstName}` : "Bonjour";
  document.getElementById("dashboard-greeting").textContent =
    `Voici l'activité de ${currentProfile.establishment_name || "ton atelier"}, ${new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })}.`;

  renderSubscriptionBanner();

  await Promise.all([
    loadStats(),
    loadChart(),
    loadLinkRequests(),
    loadRemoteOrders(),
    loadAgenda(),
    loadRecentOrders(),
    loadRecentClients(),
  ]);
}

/** Rappel de fin d'essai / d'abonnement. */
function renderSubscriptionBanner() {
  const sub = currentProfile.subscription;
  if (!sub || currentProfile.isPlatformOwner) return;

  const end = sub.status === "trial" ? sub.trial_ends_at : sub.current_period_end;
  const days = daysUntil(end);
  if (days > TRIAL_WARNING_DAYS) return;
  const text =
    sub.status === "trial"
      ? `Ton essai gratuit se termine dans <strong>${days} jour${days > 1 ? "s" : ""}</strong> (le ${formatDate(end)}).`
      : `Ton abonnement expire dans <strong>${days} jour${days > 1 ? "s" : ""}</strong> (le ${formatDate(end)}).`;
  document.getElementById("subscription-banner").innerHTML = `
    <div class="banner banner-warning"><span>${text}</span>
      <a class="btn btn-primary btn-sm" href="subscription.html">${sub.status === "trial" ? "Choisir une formule" : "Renouveler"}</a></div>`;
}

async function loadStats() {
  const { data, error } = await supabase.rpc("workspace_stats");
  const s = Array.isArray(data) ? data[0] : data;
  if (error || !s) {
    console.error(error);
    showToast("Impossible de charger les indicateurs.", "error");
    return;
  }

  const set = (id, value) => (document.getElementById(id).textContent = value);
  const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
  set("kpi-in-progress", s.open_orders);
  set("kpi-in-progress-sub", plural(s.ready_orders, "prête à remettre", "prêtes à remettre"));
  set("kpi-late", s.late_orders);
  set("kpi-late-sub", plural(s.due_soon, "à remettre sous 3 jours", "à remettre sous 3 jours"));
  set("kpi-cashed", formatMoney(s.cashed_month));
  set("kpi-cashed-sub", `sur ${formatMoney(s.invoiced_month)} facturés`);
  set("kpi-unpaid", formatMoney(s.unpaid_amount));
  set("kpi-unpaid-sub", plural(s.unpaid_count, "facture ouverte", "factures ouvertes"));
  document.getElementById("kpi-late").classList.toggle("text-danger", s.late_orders > 0);

  renderOnboarding(s);
}

/** Démarrage guidé, masqué une fois les étapes terminées. */
function renderOnboarding(s) {
  const steps = [
    { done: Boolean(currentProfile.establishment_name && currentProfile.establishment_phone), label: "Présenter ton atelier", hint: "Nom, téléphone, adresse", href: "settings.html" },
    { done: s.clients_count > 0, label: "Ajouter un client", hint: "Nom et téléphone", href: "clients.html?new=1" },
    { done: s.measurements_count > 0, label: "Prendre ses mesures", hint: "Depuis la fiche client", href: "clients.html" },
    { done: s.orders_count > 0, label: "Créer une commande", hint: "La facture suit toute seule", href: "orders.html?new=1" },
    { done: s.catalog_count > 0, label: "Publier un modèle", hint: "Visible dans la marketplace", href: "catalog-manage.html" },
  ];
  const done = steps.filter((x) => x.done).length;
  const el = document.getElementById("onboarding");
  if (done === steps.length) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `
    <section class="card" aria-labelledby="onboarding-title">
      <div class="card-header-row"><h2 class="card-title" id="onboarding-title">Bien démarrer</h2><span class="text-muted text-sm">${done} étape${done > 1 ? "s" : ""} sur ${steps.length}</span></div>
      <div class="progress" aria-hidden="true"><span style="width:${(done / steps.length) * 100}%"></span></div>
      <ol class="onboarding-steps">
        ${steps
          .map(
            (x, i) => `<li class="${x.done ? "step-complete" : ""}"><a href="${x.href}">
              <span class="onboarding-check">${x.done ? icon("check") : i + 1}</span>
              <span><strong>${x.label}</strong><span class="text-muted text-sm">${x.done ? "Terminé" : x.hint}</span></span></a></li>`
          )
          .join("")}
      </ol>
    </section>`;
}

async function loadChart() {
  const container = document.getElementById("revenue-chart");
  const { data, error } = await supabase.rpc("monthly_revenue", { p_months: 6 });
  if (error) {
    container.innerHTML = `<p class="text-muted">Graphique indisponible.</p>`;
    return;
  }
  renderRevenueChart(container, data);
}

/** Demandes de rattachement de clients (portail client) à valider. */
async function loadLinkRequests() {
  const container = document.getElementById("link-requests");
  const { data, error } = await supabase.rpc("pending_link_requests");
  if (error || !data?.length) {
    container.innerHTML = "";
    return;
  }

  container.innerHTML = `
    <div class="card card-highlight">
      <h2 class="card-title">${icon("link")} Demandes d'accès à l'espace client (${data.length})</h2>
      <p class="text-muted text-sm">Ces personnes ont créé un compte client avec un numéro enregistré chez toi.
        Valide uniquement si tu reconnais ton client : il verra ses mesures, commandes et factures.</p>
      <div class="list">
        ${data
          .map(
            (r) => `
          <div class="list-item" data-request="${r.request_id}">
            <div>
              <strong>${escapeHtml(r.requester_name)}</strong> (${escapeHtml(r.requester_phone || "—")})
              <div class="text-muted text-sm">souhaite accéder à la fiche
                <a class="link-plain" href="client-detail.html?id=${r.client_id}">${escapeHtml(r.client_name)}</a>, ${escapeHtml(r.client_phone)}</div>
            </div>
            <div class="list-item-actions">
              <button class="btn btn-primary btn-sm approve-link-btn" data-id="${r.request_id}" type="button">Valider</button>
              <button class="btn btn-secondary btn-sm reject-link-btn" data-id="${r.request_id}" type="button">Refuser</button>
            </div>
          </div>`
          )
          .join("")}
      </div>
    </div>`;

  container.querySelectorAll(".approve-link-btn").forEach((btn) => btn.addEventListener("click", () => reviewLinkRequest(btn, true)));
  container.querySelectorAll(".reject-link-btn").forEach((btn) => btn.addEventListener("click", () => reviewLinkRequest(btn, false)));
}

async function reviewLinkRequest(btn, approve) {
  btn.disabled = true;
  const { error } = await supabase.rpc(approve ? "approve_client_link" : "reject_client_link", { p_request_id: btn.dataset.id });
  if (error) {
    btn.disabled = false;
    showToast(mapDbError(error), "error");
    return;
  }
  showToast(approve ? "Accès validé : le client voit maintenant son espace." : "Demande refusée.", "success");
  await loadLinkRequests();
}

/** Commandes passées à distance par des clients (marketplace), encore en attente. */
async function loadRemoteOrders() {
  const container = document.getElementById("remote-orders");
  const { data, error } = await supabase
    .from("orders")
    .select("id, order_number, garment_description, quantity, total_price, due_date, created_at, clients(full_name, phone)")
    .not("catalog_item_id", "is", null)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(10);

  if (error || !data?.length) {
    container.innerHTML = "";
    return;
  }

  container.innerHTML = `
    <div class="card card-highlight">
      <h2 class="card-title">${icon("bag")} Commandes reçues en ligne (${data.length})</h2>
      <div class="list">
        ${data
          .map((o) => {
            const tel = telHref(o.clients?.phone);
            return `
          <div class="list-item">
            <div>
              <strong>${escapeHtml(o.clients?.full_name || "—")}</strong> : ${escapeHtml(o.garment_description)} × ${o.quantity}
              <div class="text-muted text-sm">${escapeHtml(o.order_number)} · ${formatMoney(o.total_price)} · souhaitée pour le ${formatDate(o.due_date)}</div>
            </div>
            <div class="list-item-actions">
              ${tel ? `<a class="btn btn-secondary btn-sm" href="${tel}">${icon("phone")} Appeler</a>` : ""}
              <a class="btn btn-primary btn-sm" href="order-detail.html?id=${o.id}">Ouvrir</a>
            </div>
          </div>`;
          })
          .join("")}
      </div>
    </div>`;
}

/** Commandes à remettre bientôt ou déjà en retard. */
async function loadAgenda() {
  const container = document.getElementById("delivery-alerts");
  const { data, error, count } = await supabase
    .from("orders")
    .select("id, order_number, garment_description, due_date, status, clients(full_name)", { count: "exact" })
    .in("status", ["pending", "in_progress", "ready"])
    .lte("due_date", todayISO(DELIVERY_ALERT_DAYS))
    .order("due_date", { ascending: true })
    .limit(AGENDA_LIMIT);

  if (error) {
    container.innerHTML = `<p class="text-muted">Erreur de chargement.</p>`;
    return;
  }
  if (!data.length) {
    container.innerHTML = `<p class="text-muted">Rien à remettre dans les ${DELIVERY_ALERT_DAYS} prochains jours.</p>`;
    return;
  }

  container.innerHTML =
    data
      .map(
        (o) => `<a class="agenda-item" href="order-detail.html?id=${o.id}">
          ${agendaDateHtml(o.due_date)}
          <div><strong>${escapeHtml(o.clients?.full_name || "—")}</strong><span class="text-muted text-sm">${escapeHtml(o.garment_description)}</span></div>
          ${orderStatusBadge(o)}
        </a>`
      )
      .join("") +
    (count > data.length ? `<p class="text-sm" style="margin:8px 8px 0;"><a class="link-plain" href="orders.html?status=open">et ${count - data.length} autre(s) commande(s)</a></p>` : "");
}

async function loadRecentOrders() {
  const tableBody = document.getElementById("recent-orders-table-body");
  const { data, error } = await supabase
    .from("orders")
    .select("id, order_number, garment_description, due_date, status, total_price, clients(full_name)")
    .order("created_at", { ascending: false })
    .limit(RECENT_LIMIT);

  if (error || !data.length) {
    tableBody.innerHTML = tableMessageRow(5, error ? "Erreur de chargement." : "Aucune commande pour le moment.", error ? "error" : "muted");
    return;
  }

  tableBody.innerHTML = data
    .map(
      (o) => `
    <tr class="clickable-row" data-href="order-detail.html?id=${o.id}" tabindex="0">
      <td data-label="Client">${nameCell(o.clients?.full_name || "—", o.order_number)}</td>
      <td data-label="Vêtement">${escapeHtml(o.garment_description)}</td>
      <td data-label="Remise">${formatDate(o.due_date)}</td>
      <td data-label="Total" class="num">${formatMoney(o.total_price)}</td>
      <td data-label="Statut">${orderStatusBadge(o)}</td>
    </tr>`
    )
    .join("");
  bindClickableRows(tableBody);
}

async function loadRecentClients() {
  const container = document.getElementById("recent-clients");
  const { data, error } = await supabase
    .from("clients")
    .select("id, full_name, phone, created_at")
    .order("created_at", { ascending: false })
    .limit(RECENT_LIMIT);

  if (error || !data.length) {
    container.innerHTML = `<p class="text-muted">${error ? "Erreur de chargement." : "Aucun client pour le moment."}</p>`;
    return;
  }
  container.innerHTML = data
    .map((c) => `<a class="list-item" href="client-detail.html?id=${c.id}">${nameCell(c.full_name, c.phone)}<span class="text-muted text-sm">${formatDate(c.created_at)}</span></a>`)
    .join("");
}
