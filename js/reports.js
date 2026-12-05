// =============================================================
// TAILORFLOW — Rapports & extraction de la facturation
// =============================================================
import { supabase } from "./supabaseClient.js";
import { requireAuth } from "./auth.js";
import { renderNav } from "./nav.js";
import {
  escapeHtml, formatDate, formatMoney, invoiceStatusBadge, INVOICE_STATUS_LABELS, todayISO, tableMessageRow,
  PAYMENT_METHOD_LABELS, showToast, fetchAll, nameCell, dateToISO,
} from "./utils.js";

let currentProfile = null;
let currentRows = [];
let currentPayments = [];
let loadToken = 0;

const fromDateInput = document.getElementById("from-date");
const toDateInput = document.getElementById("to-date");
const statusFilter = document.getElementById("status-filter");
const includeCancelled = document.getElementById("include-cancelled");
const tableBody = document.getElementById("report-table-body");
const summaryEl = document.getElementById("report-summary");

init();

async function init() {
  currentProfile = await requireAuth();
  if (!currentProfile) return;
  renderNav(currentProfile, "reports");

  setRange("month");

  document.getElementById("report-filters").addEventListener("submit", (e) => {
    e.preventDefault();
    loadReport();
  });
  document.querySelectorAll("[data-range]").forEach((btn) =>
    btn.addEventListener("click", () => {
      setRange(btn.dataset.range);
      loadReport();
    })
  );
  document.getElementById("export-excel-btn").addEventListener("click", exportExcel);
  document.getElementById("export-pdf-btn").addEventListener("click", () => window.print());
  await loadReport();
}

function setRange(range) {
  const now = new Date();
  const iso = dateToISO;
  document.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("is-active", b.dataset.range === range));
  let from;
  if (range === "month") from = new Date(now.getFullYear(), now.getMonth(), 1);
  else if (range === "last-month") {
    from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    toDateInput.value = iso(new Date(now.getFullYear(), now.getMonth(), 0));
    fromDateInput.value = iso(from);
    return;
  } else if (range === "year") from = new Date(now.getFullYear(), 0, 1);
  else from = new Date(now.getFullYear(), now.getMonth(), 1);
  fromDateInput.value = iso(from);
  toDateInput.value = todayISO();
}

/** Bornes de la période en ISO (heure locale → UTC). */
function periodBounds() {
  const from = fromDateInput.value ? new Date(fromDateInput.value + "T00:00:00").toISOString() : null;
  const to = toDateInput.value ? new Date(toDateInput.value + "T23:59:59.999").toISOString() : null;
  return { from, to };
}

async function loadReport() {
  tableBody.innerHTML = tableMessageRow(8, "Chargement...");
  const { from, to } = periodBounds();

  if (from && to && from > to) {
    currentRows = [];
    currentPayments = [];
    renderSummary();
    tableBody.innerHTML = tableMessageRow(8, "La date de début doit précéder la date de fin.", "error");
    return;
  }

  const invoicesQuery = () => {
    let query = supabase
      .from("invoices")
      .select("id, invoice_number, amount_total, amount_paid, status, issued_at, orders!inner(order_number, status, garment_description, clients(full_name, phone))")
      .order("issued_at", { ascending: false })
      .order("id");
    if (from) query = query.gte("issued_at", from);
    if (to) query = query.lte("issued_at", to);
    if (statusFilter.value) query = query.eq("status", statusFilter.value);
    if (!includeCancelled.checked) query = query.neq("orders.status", "cancelled");
    return query;
  };
  const paymentsQuery = () => {
    let query = supabase.from("payments").select("amount, payment_method, paid_at, invoices(invoice_number)").order("paid_at").order("id");
    if (from) query = query.gte("paid_at", from);
    if (to) query = query.lte("paid_at", to);
    return query;
  };

  const token = ++loadToken;
  const [{ data, error }, payments] = await Promise.all([fetchAll(invoicesQuery), fetchAll(paymentsQuery)]);
  if (token !== loadToken) return;

  if (error) {
    tableBody.innerHTML = tableMessageRow(8, "Erreur de chargement.", "error");
    console.error(error);
    return;
  }

  currentRows = data || [];
  currentPayments = payments.data || [];
  renderSummary();
  renderTable();
}

function renderSummary() {
  // Une commande annulée n'est plus due : elle n'entre pas dans les totaux.
  const due = currentRows.filter((r) => r.orders?.status !== "cancelled");
  const totalAmount = due.reduce((sum, r) => sum + Number(r.amount_total), 0);
  const totalPaid = due.reduce((sum, r) => sum + Number(r.amount_paid), 0);
  const cashed = currentPayments.reduce((sum, p) => sum + Number(p.amount), 0);

  const byMethod = {};
  for (const p of currentPayments) byMethod[p.payment_method] = (byMethod[p.payment_method] || 0) + Number(p.amount);
  const methodsHtml = Object.entries(byMethod)
    .map(([m, v]) => `<span class="chip">${escapeHtml(PAYMENT_METHOD_LABELS[m] || m)} : ${formatMoney(v)}</span>`)
    .join(" ");

  summaryEl.innerHTML = `
    <div class="kpi-grid kpi-grid-compact">
      <div><div class="kpi-label">Factures émises</div><div class="kpi-value">${currentRows.length}</div></div>
      <div><div class="kpi-label">Total facturé</div><div class="kpi-value">${formatMoney(totalAmount)}</div></div>
      <div><div class="kpi-label">Payé sur ces factures</div><div class="kpi-value text-success">${formatMoney(totalPaid)}</div></div>
      <div><div class="kpi-label">Reste à encaisser</div><div class="kpi-value text-warning">${formatMoney(totalAmount - totalPaid)}</div></div>
      <div><div class="kpi-label">Encaissements de la période</div><div class="kpi-value text-success">${formatMoney(cashed)}</div></div>
    </div>
    ${methodsHtml ? `<div class="chip-row">${methodsHtml}</div>` : ""}
    <p class="print-only text-sm">Période du ${formatDate(fromDateInput.value)} au ${formatDate(toDateInput.value)} — ${escapeHtml(currentProfile.establishment_name || "")}</p>
  `;
}

function renderTable() {
  if (!currentRows.length) {
    tableBody.innerHTML = tableMessageRow(8, "Aucune facture sur cette période.");
    return;
  }

  tableBody.innerHTML = currentRows
    .map((inv) => {
      const remaining = Number(inv.amount_total) - Number(inv.amount_paid);
      return `
      <tr>
        <td data-label="N° facture"><a class="link-plain" href="invoice-detail.html?id=${inv.id}">${escapeHtml(inv.invoice_number)}</a></td>
        <td data-label="Client">${nameCell(inv.orders?.clients?.full_name || "—")}</td>
        <td data-label="Commande">${escapeHtml(inv.orders?.order_number || "—")}</td>
        <td data-label="Émise le">${formatDate(inv.issued_at)}</td>
        <td data-label="Total" class="num">${formatMoney(inv.amount_total)}</td>
        <td data-label="Payé" class="num">${formatMoney(inv.amount_paid)}</td>
        <td data-label="Solde" class="num">${formatMoney(remaining)}</td>
        <td data-label="Statut">${invoiceStatusBadge(inv.status)}</td>
      </tr>`;
    })
    .join("");
}

function exportExcel() {
  if (!currentRows.length) {
    showToast("Aucune donnée à exporter sur cette période.", "info");
    return;
  }
  if (typeof window.XLSX === "undefined") {
    showToast("Module Excel indisponible. Vérifie ta connexion puis recharge la page.", "error");
    return;
  }

  const rows = currentRows.map((inv) => ({
    "N° facture": inv.invoice_number,
    Client: inv.orders?.clients?.full_name || "",
    Téléphone: inv.orders?.clients?.phone || "",
    Commande: inv.orders?.order_number || "",
    Article: inv.orders?.garment_description || "",
    "Émise le": formatDate(inv.issued_at),
    "Montant total": Number(inv.amount_total),
    "Montant payé": Number(inv.amount_paid),
    "Solde restant": Number(inv.amount_total) - Number(inv.amount_paid),
    Statut: INVOICE_STATUS_LABELS[inv.status] || inv.status,
    "Commande annulée": inv.orders?.status === "cancelled" ? "Oui" : "",
  }));

  const worksheet = window.XLSX.utils.json_to_sheet(rows);
  worksheet["!cols"] = [14, 24, 14, 14, 24, 12, 14, 14, 14, 18, 10].map((wch) => ({ wch }));
  const workbook = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(workbook, worksheet, "Facturation");
  if (currentPayments.length) {
    const sheet = window.XLSX.utils.json_to_sheet(
      currentPayments.map((p) => ({
        Date: formatDate(p.paid_at),
        "N° facture": p.invoices?.invoice_number || "",
        Moyen: PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method,
        Montant: Number(p.amount),
      }))
    );
    sheet["!cols"] = [12, 16, 18, 14].map((wch) => ({ wch }));
    window.XLSX.utils.book_append_sheet(workbook, sheet, "Encaissements");
  }
  window.XLSX.writeFile(workbook, `tailorflow-facturation-${fromDateInput.value}_au_${toDateInput.value}.xlsx`);
}
