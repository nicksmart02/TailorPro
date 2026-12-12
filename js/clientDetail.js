// =============================================================
// TAILORFLOW — Fiche client
// =============================================================
import { supabase } from "./supabaseClient.js";
import { requireAuth } from "./auth.js";
import { renderNav } from "./nav.js";
import {
  escapeHtml, formatDate, formatDateTime, formatMoney, showToast, openModal, closeModal, orderStatusBadge,
  measurementGarmentLabel, measurementKvHtml, mapDbError, setButtonLoading, telHref, whatsappHref,
  copyToClipboard, tableMessageRow, bindClickableRows, confirmDialog, measurementDate,
} from "./utils.js";
import { icon } from "./icons.js";

const params = new URLSearchParams(window.location.search);
const clientId = params.get("id");

let currentProfile = null;
let currentClient = null;
let garmentTypes = [];
let measurements = [];
let editingMeasurement = null; // fiche en cours de modification (null = nouvelle fiche)

if (!clientId) window.location.href = "clients.html";
else init();

async function init() {
  currentProfile = await requireAuth();
  if (!currentProfile) return;
  renderNav(currentProfile, "clients");

  await loadGarmentTypes();
  const ok = await loadClient();
  if (!ok) return;

  await Promise.all([loadPortalAccess(), loadMeasurements(), loadOrders()]);

  document.getElementById("edit-client-btn").addEventListener("click", openEditModal);
  document.getElementById("close-edit-modal").addEventListener("click", () => closeModal("edit-modal"));
  document.getElementById("cancel-edit-form").addEventListener("click", () => closeModal("edit-modal"));
  document.getElementById("edit-form").addEventListener("submit", handleSaveClient);
  document.getElementById("delete-client-btn").addEventListener("click", handleDeleteClient);

  document.getElementById("new-measurement-btn").addEventListener("click", () => openMeasurementModal());
  document.getElementById("close-measurement-modal").addEventListener("click", () => closeModal("measurement-modal"));
  document.getElementById("cancel-measurement-form").addEventListener("click", () => closeModal("measurement-modal"));
  document.getElementById("garment_type").addEventListener("change", renderMeasurementFields);
  document.getElementById("measurement-form").addEventListener("submit", handleSaveMeasurement);
  document.getElementById("close-history-modal").addEventListener("click", () => closeModal("history-modal"));
}

// ---------------------------------------------------------------
// Client
// ---------------------------------------------------------------

async function loadClient() {
  const { data, error } = await supabase.from("clients").select("*").eq("id", clientId).single();
  if (error || !data) {
    showToast("Client introuvable.", "error");
    window.location.href = "clients.html";
    return false;
  }
  currentClient = data;
  renderClient();
  return true;
}

function renderClient() {
  const c = currentClient;
  document.title = `${c.full_name} — TailorFlow`;
  document.getElementById("client-name").textContent = c.full_name;
  document.getElementById("client-info").innerHTML = `
    <dt>Téléphone</dt><dd>${escapeHtml(c.phone)}</dd>
    <dt>Email</dt><dd>${escapeHtml(c.email || "—")}</dd>
    <dt>Adresse</dt><dd>${escapeHtml(c.address || "—")}</dd>
    <dt>Client depuis</dt><dd>${formatDate(c.created_at)}</dd>
  `;

  const notesCard = document.getElementById("client-notes-card");
  notesCard.style.display = c.notes ? "block" : "none";
  document.getElementById("client-notes").textContent = c.notes || "";

  const tel = telHref(c.phone);
  const wa = whatsappHref(c.phone, `Bonjour ${c.full_name},`);
  document.getElementById("client-contact-actions").innerHTML = `
    ${tel ? `<a class="btn btn-secondary btn-sm" href="${tel}">${icon("phone")} Appeler</a>` : ""}
    ${wa ? `<a class="btn btn-secondary btn-sm" href="${wa}" target="_blank" rel="noopener">${icon("chat")} WhatsApp</a>` : ""}
    <a class="btn btn-primary btn-sm" href="orders.html?new=1&client=${c.id}">${icon("plus")} Nouvelle commande</a>
  `;
}

function openEditModal() {
  const form = document.getElementById("edit-form");
  const c = currentClient;
  form.full_name.value = c.full_name || "";
  form.phone.value = c.phone || "";
  form.email.value = c.email || "";
  form.address.value = c.address || "";
  form.notes.value = c.notes || "";
  document.getElementById("edit-form-error").textContent = "";
  openModal("edit-modal");
}

async function handleSaveClient(e) {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById("edit-form-error");
  const submitBtn = form.querySelector("button[type=submit]");
  errorEl.textContent = "";
  setButtonLoading(submitBtn, true);

  const { data, error } = await supabase
    .from("clients")
    .update({
      full_name: form.full_name.value.trim(),
      phone: form.phone.value.trim(),
      email: form.email.value.trim() || null,
      address: form.address.value.trim() || null,
      notes: form.notes.value.trim() || null,
    })
    .eq("id", clientId)
    .select("*")
    .single();

  setButtonLoading(submitBtn, false);

  if (error) {
    errorEl.textContent = error.code === "23505" ? "Tu as déjà un autre client avec ce numéro." : mapDbError(error);
    return;
  }

  currentClient = data;
  renderClient();
  closeModal("edit-modal");
  showToast("Fiche client mise à jour.", "success");
}

async function handleDeleteClient() {
  const ok = await confirmDialog(`La fiche de ${currentClient.full_name} et ses mesures seront supprimées définitivement.`, { title: "Supprimer ce client ?", confirmLabel: "Supprimer", danger: true });
  if (!ok) return;

  const { error } = await supabase.from("clients").delete().eq("id", clientId);
  if (error) {
    showToast(
      error.code === "23503" ? "Ce client a des commandes : il ne peut pas être supprimé (historique de facturation)." : mapDbError(error),
      "error"
    );
    return;
  }
  showToast("Client supprimé.", "success");
  window.location.href = "clients.html";
}

// ---------------------------------------------------------------
// Espace client en ligne (portail)
// ---------------------------------------------------------------

async function loadPortalAccess() {
  const container = document.getElementById("portal-access");
  const c = currentClient;

  if (c.user_id) {
    container.innerHTML = `
      <div class="portal-row">
        <div>
          <span class="badge badge-delivered">Espace client activé</span>
          <p class="text-muted text-sm">Ce client consulte ses mesures, commandes et factures, et peut commander à distance depuis ton catalogue.</p>
        </div>
        <button class="btn btn-secondary btn-sm" id="revoke-access-btn" type="button">Retirer l'accès</button>
      </div>`;
    document.getElementById("revoke-access-btn").addEventListener("click", revokeAccess);
    return;
  }

  // Demandes de rattachement en attente pour cette fiche.
  const { data: requests } = await supabase.rpc("pending_link_requests");
  const mine = (requests || []).filter((r) => r.client_id === clientId);

  container.innerHTML = `
    ${mine
      .map(
        (r) => `
      <div class="banner banner-info">
        <span><strong>${escapeHtml(r.requester_name)}</strong> (${escapeHtml(r.requester_phone || "—")}) demande l'accès à cette fiche.</span>
        <span class="list-item-actions">
          <button class="btn btn-primary btn-sm link-approve" data-id="${r.request_id}" type="button">Valider</button>
          <button class="btn btn-secondary btn-sm link-reject" data-id="${r.request_id}" type="button">Refuser</button>
        </span>
      </div>`
      )
      .join("")}
    <div class="portal-row">
      <div>
        <span class="text-muted">Ce client n'a pas encore d'espace en ligne.</span>
        <p class="text-muted text-sm">Génère un code d'invitation et envoie-le-lui : il pourra suivre ses commandes et commander à distance.</p>
      </div>
      <button class="btn btn-secondary btn-sm" id="generate-invite-btn" type="button">${c.portal_invite_code ? "Nouveau code" : "Générer un accès"}</button>
    </div>
    <div id="portal-invite-result"></div>`;

  container.querySelectorAll(".link-approve").forEach((b) => b.addEventListener("click", () => reviewLink(b.dataset.id, true)));
  container.querySelectorAll(".link-reject").forEach((b) => b.addEventListener("click", () => reviewLink(b.dataset.id, false)));
  document.getElementById("generate-invite-btn").addEventListener("click", handleGenerateInvite);

  const expired = c.portal_invite_expires_at && new Date(c.portal_invite_expires_at) < new Date();
  if (c.portal_invite_code && !expired) showInviteResult(c.portal_invite_code);
}

async function reviewLink(requestId, approve) {
  const { error } = await supabase.rpc(approve ? "approve_client_link" : "reject_client_link", { p_request_id: requestId });
  if (error) {
    showToast(mapDbError(error), "error");
    return;
  }
  showToast(approve ? "Accès validé." : "Demande refusée.", "success");
  await loadClient();
  await loadPortalAccess();
}

async function revokeAccess() {
  if (!(await confirmDialog("Ce client ne verra plus ses commandes ni ses mesures chez toi. Il pourra redemander l'accès.", { title: "Retirer l'accès en ligne ?", confirmLabel: "Retirer l'accès", danger: true }))) return;
  const { data, error } = await supabase.from("clients").update({ user_id: null }).eq("id", clientId).select("*").single();
  if (error) {
    showToast(mapDbError(error), "error");
    return;
  }
  currentClient = data;
  showToast("Accès retiré.", "success");
  await loadPortalAccess();
}

function inviteLink(code) {
  const base = `${window.location.origin}${window.location.pathname.replace(/[^/]*$/, "")}`;
  return `${base}client-signup.html?code=${encodeURIComponent(code)}`;
}

function showInviteResult(code) {
  const link = inviteLink(code);
  const atelier = currentProfile.establishment_name || "ton couturier";
  const message = `Bonjour ${currentClient.full_name}, ${atelier} t'invite à suivre tes commandes en ligne sur TailorFlow. Active ton espace ici : ${link} (code : ${code})`;
  const wa = whatsappHref(currentClient.phone, message);

  document.getElementById("portal-invite-result").innerHTML = `
    <div class="invite-box">
      <p class="text-sm">Code d'invitation, à usage unique, valable 30 jours :</p>
      <p class="invite-code">${escapeHtml(code)}</p>
      <p class="text-sm text-muted invite-link">${escapeHtml(link)}</p>
      <div class="button-row">
        <button class="btn btn-secondary btn-sm" id="copy-invite-btn" type="button">Copier le lien</button>
        ${wa ? `<a class="btn btn-primary btn-sm" href="${wa}" target="_blank" rel="noopener">Envoyer par WhatsApp</a>` : ""}
      </div>
    </div>`;
  document.getElementById("copy-invite-btn").addEventListener("click", () => copyToClipboard(link, "Lien d'invitation copié."));
}

async function handleGenerateInvite(e) {
  const btn = e.currentTarget;
  setButtonLoading(btn, true, "Génération...");
  const { data, error } = await supabase.rpc("generate_client_invite", { p_client_id: clientId });
  setButtonLoading(btn, false);

  if (error) {
    showToast(mapDbError(error, "Erreur lors de la génération de l'accès."), "error");
    return;
  }
  currentClient.portal_invite_code = data;
  showInviteResult(data);
  showToast("Code d'invitation généré.", "success");
}

// ---------------------------------------------------------------
// Mesures
// ---------------------------------------------------------------

async function loadGarmentTypes() {
  const { data, error } = await supabase.from("garment_types").select("key, label, fields").order("label", { ascending: true });
  if (!error && data) garmentTypes = data;

  const select = document.getElementById("garment_type");
  select.innerHTML =
    `<option value="">-- Choisir un type --</option>` +
    garmentTypes.map((g) => `<option value="${escapeHtml(g.key)}">${escapeHtml(g.label)}</option>`).join("");
}

/**
 * Ouvre la fiche en création (sans argument) ou en modification.
 * En modification, le vêtement est figé et les valeurs actuelles sont pré-remplies.
 */
function openMeasurementModal(measurement = null) {
  editingMeasurement = measurement;
  const form = document.getElementById("measurement-form");
  form.reset();
  document.getElementById("measurement-form-error").textContent = "";
  document.getElementById("existing-measurement-hint").innerHTML = "";
  document.getElementById("no-garment-types").style.display = garmentTypes.length || measurement ? "none" : "block";
  document.getElementById("measurement-modal-title").textContent = measurement
    ? `Modifier les mesures : ${measurementGarmentLabel(measurement, garmentTypes)}`
    : "Nouvelle fiche de mesure";
  document.getElementById("measurement-edit-hint").hidden = !measurement;
  form.querySelector("button[type=submit]").textContent = measurement ? "Enregistrer les modifications" : "Enregistrer";

  const select = form.garment_type;
  if (measurement && !garmentTypes.some((g) => g.key === measurement.garment_type)) {
    select.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(measurement.garment_type)}">${escapeHtml(measurementGarmentLabel(measurement))}</option>`);
  }
  select.value = measurement ? measurement.garment_type : "";
  select.disabled = Boolean(measurement);
  renderMeasurementFields();
  openModal("measurement-modal");
  if (measurement) form.querySelector("#measurement-fields input")?.focus();
}

/** Champs de la fiche : ceux du type de vêtement, plus ceux déjà enregistrés sur la fiche modifiée. */
function measurementFieldsFor(type) {
  const fields = [...(garmentTypes.find((g) => g.key === type)?.fields || [])];
  if (editingMeasurement) {
    for (const [key, meta] of Object.entries(editingMeasurement.field_meta || {})) {
      if (!fields.some((f) => f.key === key)) fields.push({ key, label: meta.label, unit: meta.unit });
    }
    for (const key of Object.keys(editingMeasurement.values || {})) {
      if (!fields.some((f) => f.key === key)) fields.push({ key, label: key.replace(/_/g, " "), unit: "cm" });
    }
  }
  return fields;
}

function renderMeasurementFields() {
  const type = document.getElementById("garment_type").value;
  const container = document.getElementById("measurement-fields");
  const values = editingMeasurement?.values || {};

  container.innerHTML = measurementFieldsFor(type)
    .map(
      (f) => `
    <div class="form-group">
      <label for="mf_${escapeHtml(f.key)}">${escapeHtml(f.label)}${f.unit ? ` (${escapeHtml(f.unit)})` : ""}</label>
      <input type="number" inputmode="decimal" step="0.1" min="0" max="500" id="mf_${escapeHtml(f.key)}" name="mf_${escapeHtml(f.key)}"
        value="${values[f.key] ?? ""}" required />
    </div>`
    )
    .join("");

  // Fiche déjà existante pour ce vêtement : proposer de la modifier plutôt que d'en créer une seconde.
  const hint = document.getElementById("existing-measurement-hint");
  const existing = !editingMeasurement && measurements.find((m) => m.garment_type === type);
  hint.innerHTML = existing
    ? `<div class="banner banner-info"><span>Ce client a déjà une fiche ${escapeHtml(measurementGarmentLabel(existing, garmentTypes))}
        (mesures du ${formatDate(measurementDate(existing))}). S'il a changé, modifie-la plutôt.</span>
        <button class="btn btn-primary btn-sm" type="button" id="edit-existing-btn">Modifier cette fiche</button></div>`
    : "";
  document.getElementById("edit-existing-btn")?.addEventListener("click", () => openMeasurementModal(existing));
}

async function loadMeasurements() {
  const container = document.getElementById("measurements-list");
  const { data, error } = await supabase
    .from("measurements")
    .select("id, garment_type, garment_label, field_meta, values, version, created_at, updated_at")
    .eq("client_id", clientId)
    .order("version", { ascending: false });

  if (error) {
    container.innerHTML = `<p class="error-message">Erreur de chargement des mesures.</p>`;
    return;
  }
  measurements = data;
  if (!data.length) {
    container.innerHTML = `<div class="empty-state">Aucune fiche de mesure. Prends les mesures du client pour pouvoir créer une commande.</div>`;
    return;
  }

  container.innerHTML = data
    .map(
      (m) => `
    <div class="card measurement-card">
      <div class="measurement-card-header">
        <strong>${escapeHtml(measurementGarmentLabel(m, garmentTypes))}</strong>
        <span class="text-muted text-sm">${
          m.updated_at ? `Modifiée le ${formatDateTime(m.updated_at)} · prise le ${formatDate(m.created_at)}` : `Prise le ${formatDateTime(m.created_at)}`
        }</span>
      </div>
      <dl class="measure-grid">${measurementKvHtml(m, garmentTypes)}</dl>
      <div class="button-row">
        <button class="btn btn-primary btn-sm edit-measurement-btn" data-id="${m.id}" type="button">Modifier les mesures</button>
        ${m.updated_at ? `<button class="btn btn-ghost btn-sm measurement-history-btn" data-id="${m.id}" type="button">Historique</button>` : ""}
        <a class="btn btn-secondary btn-sm" href="orders.html?new=1&client=${clientId}&measurement=${m.id}">Commander avec cette mesure</a>
      </div>
    </div>`
    )
    .join("");

  container.querySelectorAll(".edit-measurement-btn").forEach((b) =>
    b.addEventListener("click", () => openMeasurementModal(measurements.find((m) => m.id === b.dataset.id)))
  );
  container.querySelectorAll(".measurement-history-btn").forEach((b) =>
    b.addEventListener("click", () => openMeasurementHistory(measurements.find((m) => m.id === b.dataset.id)))
  );
}

/** Historique des modifications d'une fiche (journal d'activité). */
async function openMeasurementHistory(m) {
  const list = document.getElementById("history-list");
  document.getElementById("history-modal-title").textContent = `Historique : ${measurementGarmentLabel(m, garmentTypes)}`;
  list.innerHTML = `<p class="text-muted">Chargement...</p>`;
  openModal("history-modal");

  const { data, error } = await supabase
    .from("audit_logs")
    .select("created_at, metadata")
    .eq("entity_id", m.id)
    .eq("action", "measurement_updated")
    .order("created_at", { ascending: false })
    .limit(50);

  if (error || !data.length) {
    list.innerHTML = `<p class="text-muted">${error ? "Historique indisponible." : "Aucune modification enregistrée."}</p>`;
    return;
  }
  const num = (v) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("fr-FR"));
  list.innerHTML =
    data
      .map(
        (h) => `
      <div class="history-entry">
        <div class="text-muted text-sm">${formatDateTime(h.created_at)}</div>
        <ul>${(h.metadata?.changes || [])
          .map((c) => `<li>${escapeHtml(c.label)} : <s>${num(c.from)}</s> → <strong>${num(c.to)}</strong> ${escapeHtml(c.unit || "")}</li>`)
          .join("")}</ul>
      </div>`
      )
      .join("") + `<p class="text-muted text-sm">Première prise de mesures le ${formatDateTime(m.created_at)}.</p>`;
}

async function handleSaveMeasurement(e) {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById("measurement-form-error");
  errorEl.textContent = "";

  const type = form.garment_type.value;
  const garment = garmentTypes.find((g) => g.key === type);
  if (!garment && !editingMeasurement) {
    errorEl.textContent = "Choisis un type de vêtement.";
    return;
  }

  const values = {};
  const fieldMeta = {};
  for (const f of measurementFieldsFor(type)) {
    const raw = form[`mf_${f.key}`]?.value;
    const num = parseFloat(String(raw).replace(",", "."));
    if (Number.isNaN(num)) {
      errorEl.textContent = `Valeur manquante : ${f.label}.`;
      return;
    }
    if (num < 0 || num > 500) {
      errorEl.textContent = `${f.label} : la valeur doit être comprise entre 0 et 500.`;
      return;
    }
    values[f.key] = num;
    fieldMeta[f.key] = { label: f.label, unit: f.unit || "cm" };
  }

  const submitBtn = form.querySelector("button[type=submit]");
  setButtonLoading(submitBtn, true);

  let error;
  let unchanged = false;
  if (editingMeasurement) {
    unchanged = Object.entries(values).every(([k, v]) => Number(editingMeasurement.values?.[k]) === v);
    if (!unchanged) {
      ({ error } = await supabase.from("measurements").update({ values, field_meta: fieldMeta }).eq("id", editingMeasurement.id));
    }
  } else {
    ({ error } = await supabase.from("measurements").insert({
      client_id: clientId,
      garment_type: type,
      garment_label: garment.label,
      field_meta: fieldMeta,
      values,
      taken_by: currentProfile.id,
    }));
  }

  setButtonLoading(submitBtn, false);

  if (error) {
    errorEl.textContent = mapDbError(error, "Erreur lors de l'enregistrement de la mesure.");
    console.error(error);
    return;
  }

  closeModal("measurement-modal");
  showToast(
    editingMeasurement ? (unchanged ? "Aucune mesure n'a changé." : "Mesures mises à jour. L'ancienne version reste dans l'historique.") : "Fiche de mesure enregistrée.",
    unchanged ? "info" : "success"
  );
  await loadMeasurements();
}

// ---------------------------------------------------------------
// Commandes
// ---------------------------------------------------------------

async function loadOrders() {
  const tbody = document.getElementById("orders-table-body");
  const { data, error } = await supabase
    .from("orders")
    .select("id, order_number, garment_description, status, due_date, total_price, invoices(amount_paid)")
    .eq("client_id", clientId)
    .order("created_at", { ascending: false });

  if (error) {
    tbody.innerHTML = tableMessageRow(5, "Erreur de chargement des commandes.", "error");
    return;
  }
  if (!data.length) {
    tbody.innerHTML = tableMessageRow(5, "Aucune commande pour ce client.");
    return;
  }

  tbody.innerHTML = data
    .map((o) => {
      const inv = Array.isArray(o.invoices) ? o.invoices[0] : o.invoices;
      return `
      <tr class="clickable-row" data-href="order-detail.html?id=${o.id}" tabindex="0">
        <td data-label="N°">${escapeHtml(o.order_number)}</td>
        <td data-label="Description">${escapeHtml(o.garment_description)}</td>
        <td data-label="Échéance">${formatDate(o.due_date)}</td>
        <td data-label="Statut">${orderStatusBadge(o)}</td>
        <td data-label="Payé / Total">${formatMoney(inv?.amount_paid || 0)} / ${formatMoney(o.total_price)}</td>
      </tr>`;
    })
    .join("");
  bindClickableRows(tbody);
}
