// =============================================================
// TAILORFLOW — Paramètres de l'atelier + administration de la plateforme
// =============================================================
import { supabase } from "./supabaseClient.js";
import { requireAuth } from "./auth.js";
import { renderNav } from "./nav.js";
import {
  escapeHtml, showToast, formatDate, formatMoney, mapDbError, setButtonLoading, tableMessageRow, daysUntil,
  debounce, confirmDialog, formatDateTime, fetchAll, PAYMENT_METHOD_LABELS, ORDER_STATUS_LABELS, INVOICE_STATUS_LABELS, measurementRows,
} from "./utils.js";
import { PLANS } from "./config.js";

const ROLE_LABELS = {
  admin: "Propriétaire",
  couturier: "Couturier",
  client: "Client",
  pending: "Sans rôle",
  employee: "Couturier",
  accountant: "Couturier",
};
const SUB_LABELS = { trial: "Essai", active: "Actif", expired: "Expiré", pending: "En attente", cancelled: "Annulé" };
const OPERATOR_LABELS = { tmoney: "TMoney", flooz: "Flooz" };

let currentProfile = null;
let accounts = [];

init();

async function init() {
  currentProfile = await requireAuth({ skipBilling: true });
  if (!currentProfile) return;
  renderNav(currentProfile, "settings");

  fillProfileForm();
  document.getElementById("profile-settings-form").addEventListener("submit", handleSaveProfile);
  document.getElementById("profile-settings-fields").disabled = false;

  document.getElementById("export-data-btn").addEventListener("click", exportAllData);
  loadActivity();

  if (!currentProfile.isPlatformOwner) return;

  document.getElementById("settings-title").textContent = "Administration";
  document.getElementById("owner-only-settings").hidden = false;
  document.getElementById("accounts-search").addEventListener("input", debounce(renderAccounts, 200));
  document.getElementById("accounts-filter").addEventListener("change", renderAccounts);
  await Promise.all([loadAccounts(), loadPaymentRequests()]);
}

// ---------------------------------------------------------------
// Mon atelier
// ---------------------------------------------------------------

function fillProfileForm() {
  const form = document.getElementById("profile-settings-form");
  form.establishment_name.value = currentProfile.establishment_name || "";
  form.establishment_phone.value = currentProfile.establishment_phone || "";
  form.establishment_address.value = currentProfile.establishment_address || "";
  form.full_name.value = currentProfile.full_name || "";
  document.getElementById("account-email").textContent = currentProfile.email || "—";
}

async function handleSaveProfile(e) {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById("profile-settings-error");
  errorEl.textContent = "";

  const fullName = form.full_name.value.trim();
  if (!fullName) {
    errorEl.textContent = "Ton nom est requis.";
    return;
  }

  const payload = {
    full_name: fullName,
    establishment_name: form.establishment_name.value.trim() || null,
    establishment_phone: form.establishment_phone.value.trim() || null,
    establishment_address: form.establishment_address.value.trim() || null,
  };

  const submitBtn = form.querySelector("button[type=submit]");
  setButtonLoading(submitBtn, true);
  const { error } = await supabase.from("profiles").update(payload).eq("id", currentProfile.id);
  setButtonLoading(submitBtn, false);

  if (error) {
    errorEl.textContent = mapDbError(error, "Erreur lors de l'enregistrement.");
    console.error(error);
    return;
  }

  Object.assign(currentProfile, payload);
  renderNav(currentProfile, "settings");
  showToast("Informations de l'atelier enregistrées.", "success");
}

// ---------------------------------------------------------------
// Administration (propriétaire de la plateforme)
// ---------------------------------------------------------------

async function loadAccounts() {
  const tbody = document.getElementById("accounts-table-body");
  tbody.innerHTML = tableMessageRow(6, "Chargement...");

  const { data, error } = await supabase.rpc("admin_accounts");
  if (error) {
    tbody.innerHTML = tableMessageRow(6, mapDbError(error, "Erreur de chargement."), "error");
    console.error(error);
    return;
  }
  accounts = data || [];
  renderStats();
  renderAccounts();
}

function renderStats() {
  const tailors = accounts.filter((a) => ["couturier", "employee", "accountant"].includes(a.role));
  const clients = accounts.filter((a) => a.role === "client");
  const active = tailors.filter((a) => a.subscription_status === "active" && a.has_access);
  const trial = tailors.filter((a) => a.subscription_status === "trial" && a.has_access);
  const expired = tailors.filter((a) => !a.has_access);
  const mrr = active.reduce((sum, a) => sum + (a.plan === "annuel" ? PLANS.annuel.amount / 12 : PLANS.mensuel.amount), 0);

  document.getElementById("platform-stats").innerHTML = `
    <div class="card kpi-card"><div class="kpi-label">Ateliers</div><div class="kpi-value">${tailors.length}</div></div>
    <div class="card kpi-card"><div class="kpi-label">Abonnés actifs</div><div class="kpi-value text-success">${active.length}</div></div>
    <div class="card kpi-card"><div class="kpi-label">En essai</div><div class="kpi-value">${trial.length}</div></div>
    <div class="card kpi-card"><div class="kpi-label">Expirés</div><div class="kpi-value text-danger">${expired.length}</div></div>
    <div class="card kpi-card"><div class="kpi-label">Comptes clients</div><div class="kpi-value">${clients.length}</div></div>
    <div class="card kpi-card"><div class="kpi-label">Revenu mensuel récurrent</div><div class="kpi-value">${formatMoney(Math.round(mrr))}</div></div>
  `;
}

function subscriptionCell(a) {
  if (a.role === "admin") return '<span class="badge badge-delivered">Illimité</span>';
  if (!["couturier", "employee", "accountant"].includes(a.role)) return '<span class="text-muted">—</span>';
  if (!a.subscription_status) return '<span class="badge badge-cancelled">Aucun</span>';

  const end = a.subscription_status === "trial" ? a.trial_ends_at : a.current_period_end;
  const label = SUB_LABELS[a.subscription_status] || a.subscription_status;
  const cls = a.has_access ? (a.subscription_status === "trial" ? "badge-in_progress" : "badge-delivered") : "badge-cancelled";
  const detail = end ? (a.has_access ? `jusqu'au ${formatDate(end)} (${daysUntil(end)} j)` : `depuis le ${formatDate(end)}`) : "";
  return `<span class="badge ${cls}">${escapeHtml(a.has_access ? label : "Expiré")}${a.plan ? " · " + escapeHtml(PLANS[a.plan]?.label || a.plan) : ""}</span>
    <div class="text-muted text-sm">${detail}</div>`;
}

function renderAccounts() {
  const tbody = document.getElementById("accounts-table-body");
  const term = document.getElementById("accounts-search").value.trim().toLowerCase();
  const filter = document.getElementById("accounts-filter").value;

  const rows = accounts.filter((a) => {
    if (term && ![a.full_name, a.email, a.establishment_name].filter(Boolean).some((v) => v.toLowerCase().includes(term))) return false;
    if (filter === "tailors") return ["couturier", "employee", "accountant", "admin"].includes(a.role);
    if (filter === "clients") return a.role === "client";
    if (filter === "expired") return ["couturier", "employee", "accountant"].includes(a.role) && !a.has_access;
    if (filter === "pending") return a.role === "pending";
    return true;
  });

  if (!rows.length) {
    tbody.innerHTML = tableMessageRow(6, "Aucun compte.");
    return;
  }

  tbody.innerHTML = rows
    .map((a) => {
      const isSelf = a.id === currentProfile.id;
      const isTailor = ["couturier", "employee", "accountant"].includes(a.role);
      return `
    <tr>
      <td data-label="Compte">
        <strong>${escapeHtml(a.establishment_name || a.full_name)}</strong>${isSelf ? " <em>(vous)</em>" : ""}
        <div class="text-muted text-sm">${escapeHtml(a.full_name)} · ${escapeHtml(a.email || "—")}</div>
      </td>
      <td data-label="Rôle">${escapeHtml(ROLE_LABELS[a.role] || a.role)}<div class="text-muted text-sm">inscrit le ${formatDate(a.created_at)}</div></td>
      <td data-label="Abonnement">${subscriptionCell(a)}</td>
      <td data-label="Activité">${isTailor ? `${a.clients_count} clients · ${a.orders_count} commandes` : "—"}</td>
      <td data-label="Statut"><span class="badge ${a.is_active ? "badge-delivered" : "badge-cancelled"}">${a.is_active ? "Actif" : "Désactivé"}</span></td>
      <td data-label="">
        <div class="button-row button-row-end">
          ${isTailor ? `<button class="btn btn-secondary btn-sm grant-btn" data-id="${a.id}" data-plan="mensuel" type="button">+1 mois</button>
          <button class="btn btn-secondary btn-sm grant-btn" data-id="${a.id}" data-plan="annuel" type="button">+1 an</button>` : ""}
          ${isSelf || a.role === "admin" ? "" : `<button class="btn btn-ghost btn-sm toggle-active-btn" data-id="${a.id}" data-active="${a.is_active}" type="button">${a.is_active ? "Désactiver" : "Réactiver"}</button>`}
        </div>
      </td>
    </tr>`;
    })
    .join("");

  tbody.querySelectorAll(".grant-btn").forEach((btn) => btn.addEventListener("click", () => grantSubscription(btn)));
  tbody.querySelectorAll(".toggle-active-btn").forEach((btn) =>
    btn.addEventListener("click", () => toggleActive(btn.dataset.id, btn.dataset.active === "true"))
  );
}

async function grantSubscription(btn) {
  const account = accounts.find((a) => a.id === btn.dataset.id);
  const plan = PLANS[btn.dataset.plan];
  if (!(await confirmDialog("À utiliser pour un paiement reçu hors application (espèces...) ou un geste commercial.", {
    title: `Ajouter ${btn.dataset.plan === "annuel" ? "1 an" : "1 mois"} (${plan.label}) à « ${account.establishment_name || account.full_name} » ?`,
    confirmLabel: "Ajouter",
  }))) return;

  setButtonLoading(btn, true, "...");
  const { data, error } = await supabase.rpc("admin_grant_subscription", { p_owner_id: account.id, p_plan: btn.dataset.plan });
  setButtonLoading(btn, false);
  if (error) {
    showToast(mapDbError(error), "error");
    return;
  }
  showToast(`Abonnement prolongé jusqu'au ${formatDate(data)}.`, "success");
  await loadAccounts();
}

async function toggleActive(userId, isCurrentlyActive) {
  const action = isCurrentlyActive ? "désactiver" : "réactiver";
  if (!(await confirmDialog(
    isCurrentlyActive ? "La personne ne pourra plus se connecter ni enregistrer de données. Ses données sont conservées." : "La personne retrouvera l'accès à son espace.",
    { title: `${action.charAt(0).toUpperCase() + action.slice(1)} ce compte ?`, confirmLabel: action.charAt(0).toUpperCase() + action.slice(1), danger: isCurrentlyActive }
  ))) return;

  const { error } = await supabase.from("profiles").update({ is_active: !isCurrentlyActive }).eq("id", userId);
  if (error) {
    showToast(mapDbError(error, "Erreur lors de la mise à jour du statut."), "error");
    return;
  }
  showToast(`Compte ${isCurrentlyActive ? "désactivé" : "réactivé"}.`, "success");
  await loadAccounts();
}

async function loadPaymentRequests() {
  const tbody = document.getElementById("payment-requests-table-body");
  const { data, error } = await supabase
    .from("payment_requests")
    .select("id, plan, amount, phone_number, operator, transaction_ref, status, submitted_at, profiles!payment_requests_owner_id_fkey(full_name, email, establishment_name)")
    .eq("status", "pending")
    .order("submitted_at", { ascending: true });

  if (error) {
    tbody.innerHTML = tableMessageRow(5, "Erreur de chargement.", "error");
    console.error(error);
    return;
  }

  document.getElementById("pending-requests-count").textContent = data.length ? `(${data.length})` : "";

  if (!data.length) {
    tbody.innerHTML = tableMessageRow(5, "Aucune demande en attente.");
    return;
  }

  tbody.innerHTML = data
    .map(
      (r) => `
    <tr>
      <td data-label="Date">${formatDate(r.submitted_at)}</td>
      <td data-label="Atelier">${escapeHtml(r.profiles?.establishment_name || r.profiles?.full_name || "—")}
        <div class="text-muted text-sm">${escapeHtml(r.profiles?.email || "")}</div></td>
      <td data-label="Formule">${escapeHtml(PLANS[r.plan]?.label || r.plan)} · <strong>${formatMoney(r.amount)}</strong></td>
      <td data-label="Paiement">${escapeHtml(OPERATOR_LABELS[r.operator] || r.operator || "—")} · ${escapeHtml(r.phone_number)}
        ${r.transaction_ref ? `<div class="text-muted text-sm">Réf. ${escapeHtml(r.transaction_ref)}</div>` : ""}</td>
      <td data-label="">
        <div class="button-row button-row-end">
          <button class="btn btn-primary btn-sm approve-request-btn" data-id="${r.id}" type="button">Valider</button>
          <button class="btn btn-secondary btn-sm reject-request-btn" data-id="${r.id}" type="button">Refuser</button>
        </div>
      </td>
    </tr>`
    )
    .join("");

  tbody.querySelectorAll(".approve-request-btn").forEach((btn) => btn.addEventListener("click", () => reviewRequest(btn.dataset.id, true)));
  tbody.querySelectorAll(".reject-request-btn").forEach((btn) => btn.addEventListener("click", () => reviewRequest(btn.dataset.id, false)));
}

async function reviewRequest(id, approve) {
  const message = approve
    ? "Vérifie d'abord que l'argent a bien été reçu sur ton compte Mobile Money. L'abonnement sera activé immédiatement."
    : "L'atelier verra sa demande comme refusée et pourra en envoyer une autre.";
  if (!(await confirmDialog(message, { title: approve ? "Valider ce paiement ?" : "Refuser cette demande ?", confirmLabel: approve ? "Valider" : "Refuser", danger: !approve }))) return;

  const { error } = await supabase.rpc(approve ? "approve_payment_request" : "reject_payment_request", { p_request_id: id });
  if (error) {
    showToast(mapDbError(error), "error");
    return;
  }
  showToast(approve ? "Paiement validé, abonnement activé." : "Demande refusée.", "success");
  await Promise.all([loadPaymentRequests(), loadAccounts()]);
}

// ---------------------------------------------------------------
// Journal d'activité et export des données
// ---------------------------------------------------------------

const ACTIVITY = {
  order_created: (m) => `Commande ${m.number} créée (${formatMoney(m.total)})${m.online ? ", passée en ligne par le client" : ""}`,
  order_status: (m) => `Commande ${m.number} : ${ORDER_STATUS_LABELS[m.from] || m.from} → ${ORDER_STATUS_LABELS[m.to] || m.to}`,
  order_price: (m) => `Commande ${m.number} : total modifié de ${formatMoney(m.from)} à ${formatMoney(m.to)}`,
  order_deleted: (m) => `Commande ${m.number} supprimée (${formatMoney(m.total)})`,
  payment_added: (m) => `Paiement de ${formatMoney(m.amount)} sur ${m.number} (${PAYMENT_METHOD_LABELS[m.method] || m.method})`,
  measurement_updated: (m) =>
    `Mesures de ${m.client} (${m.garment}) modifiées : ${(m.changes || [])
      .slice(0, 2)
      .map((c) => `${c.label} ${c.from ?? "—"} → ${c.to ?? "—"} ${c.unit || ""}`.trim())
      .join(", ")}${(m.changes || []).length > 2 ? "…" : ""}`,
  payment_deleted: (m) => `Paiement de ${formatMoney(m.amount)} supprimé sur ${m.number}`,
};

async function loadActivity() {
  const container = document.getElementById("activity-log");
  const { data, error } = await supabase
    .from("audit_logs")
    .select("id, action, metadata, created_at")
    .eq("owner_id", currentProfile.id)
    .order("created_at", { ascending: false })
    .limit(15);
  if (error || !data.length) {
    container.innerHTML = `<p class="text-muted">${error ? "Journal indisponible." : "Aucune opération enregistrée pour le moment."}</p>`;
    return;
  }
  container.innerHTML = data
    .map((l) => `<div class="list-item"><span>${escapeHtml(ACTIVITY[l.action]?.(l.metadata || {}) || l.action)}</span><span class="text-muted text-sm">${formatDateTime(l.created_at)}</span></div>`)
    .join("");
}

/** Export complet de l'atelier dans un classeur Excel (une feuille par type de donnée). */
async function exportAllData(e) {
  const btn = e.currentTarget;
  if (typeof window.XLSX === "undefined") {
    showToast("Module Excel indisponible. Vérifie ta connexion puis recharge la page.", "error");
    return;
  }
  setButtonLoading(btn, true, "Préparation...");
  try {
    const load = async (makeQuery) => {
      const { data, error } = await fetchAll(makeQuery);
      if (error) throw error;
      return data;
    };
    const [clients, measurements, orders, invoices, payments] = await Promise.all([
      load(() => supabase.from("clients").select("id, full_name, phone, email, address, notes, created_at").order("full_name").order("id")),
      load(() => supabase.from("measurements").select("id, garment_type, garment_label, field_meta, values, version, created_at, updated_at, clients(full_name)").order("created_at").order("id")),
      load(() => supabase.from("orders").select("id, order_number, garment_description, fabric, quantity, unit_price, total_price, status, due_date, created_at, clients(full_name)").order("created_at").order("id")),
      load(() => supabase.from("invoices").select("id, invoice_number, amount_total, amount_paid, status, issued_at, orders(order_number)").order("issued_at").order("id")),
      load(() => supabase.from("payments").select("id, amount, payment_method, paid_at, invoices(invoice_number)").order("paid_at").order("id")),
    ]);

    const sheets = {
      Clients: clients.map((c) => ({ Nom: c.full_name, Téléphone: c.phone, Email: c.email || "", Adresse: c.address || "", Notes: c.notes || "", "Client depuis": formatDate(c.created_at) })),
      Mesures: measurements.flatMap((m) =>
        measurementRows(m).map((r) => ({ Client: m.clients?.full_name || "", Vêtement: m.garment_label || m.garment_type, "Prise le": formatDate(m.created_at), "Modifiée le": m.updated_at ? formatDate(m.updated_at) : "", Mesure: r.label, Valeur: r.value, Unité: r.unit }))
      ),
      Commandes: orders.map((o) => ({ "N°": o.order_number, Client: o.clients?.full_name || "", Article: o.garment_description, Tissu: o.fabric || "", Quantité: o.quantity, "Prix unitaire": Number(o.unit_price), Total: Number(o.total_price), Statut: ORDER_STATUS_LABELS[o.status], "Date de remise": formatDate(o.due_date), "Créée le": formatDate(o.created_at) })),
      Factures: invoices.map((i) => ({ "N°": i.invoice_number, Commande: i.orders?.order_number || "", "Émise le": formatDate(i.issued_at), Total: Number(i.amount_total), Payé: Number(i.amount_paid), Reste: Number(i.amount_total) - Number(i.amount_paid), Statut: INVOICE_STATUS_LABELS[i.status] })),
      Paiements: payments.map((p) => ({ Date: formatDate(p.paid_at), Facture: p.invoices?.invoice_number || "", Montant: Number(p.amount), Moyen: PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method })),
    };
    const book = window.XLSX.utils.book_new();
    for (const [name, rows] of Object.entries(sheets)) {
      window.XLSX.utils.book_append_sheet(book, window.XLSX.utils.json_to_sheet(rows.length ? rows : [{ Information: "Aucune donnée" }]), name);
    }
    window.XLSX.writeFile(book, `tailorflow-mes-donnees-${new Date().toISOString().slice(0, 10)}.xlsx`);
    showToast("Export terminé : le fichier Excel est téléchargé.", "success");
  } catch (err) {
    console.error(err);
    showToast("L'export n'a pas abouti. Réessaie dans un instant.", "error");
  } finally {
    setButtonLoading(btn, false);
  }
}
