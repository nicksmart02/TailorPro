// =============================================================
// TAILORFLOW — Reçu de facturation (PNG, partage et gabarit imprimable PDF)
// =============================================================
// Un seul gabarit HTML sert à l'aperçu, à l'impression / PDF et à la capture
// PNG (html2canvas) : les trois ont exactement le même rendu.

import { formatMoney, formatDate, escapeHtml, PAYMENT_METHOD_LABELS } from "./utils.js";

/**
 * Construit les données du reçu à partir d'une facture chargée avec sa commande et son client.
 * @param {object} invoice - { invoice_number, issued_at, amount_total, amount_paid, orders: {...} }
 * @param {object} establishment - { name, phone, address }
 * @param {Array} [payments] - paiements { amount, payment_method, paid_at }
 */
export function receiptDataFromInvoice(invoice, establishment = {}, payments = []) {
  const order = invoice.orders || {};
  const client = order.clients || {};
  return {
    establishmentName: establishment.name,
    establishmentPhone: establishment.phone,
    establishmentAddress: establishment.address,
    invoiceNumber: invoice.invoice_number,
    orderNumber: order.order_number || "—",
    issuedAt: invoice.issued_at,
    dueDate: order.due_date,
    cancelled: order.status === "cancelled",
    clientName: client.full_name || "—",
    clientPhone: client.phone || "—",
    garmentDescription: order.garment_description || "—",
    fabric: order.fabric,
    quantity: order.quantity || 1,
    unitPrice: order.unit_price ?? invoice.amount_total,
    totalAmount: invoice.amount_total,
    amountPaid: invoice.amount_paid,
    payments,
  };
}

/** HTML interne du reçu. Styles en ligne : nécessaires à la capture html2canvas. */
export function receiptInnerHTML(data) {
  const total = Number(data.totalAmount || 0);
  const paid = Number(data.amountPaid || 0);
  const remaining = Math.max(0, total - paid);
  const isPaid = remaining <= 0;
  const row = (label, value, style = "") =>
    `<div style="display:flex;justify-content:space-between;gap:14px;padding:3px 0;${style}"><span style="color:#5d6180;">${label}</span><strong style="text-align:right;">${value}</strong></div>`;

  const payments = (data.payments || [])
    .map((p) => row(`${formatDate(p.paid_at)} · ${escapeHtml(PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method)}`, formatMoney(p.amount), "font-size:12.5px;"))
    .join("");

  let stamp = isPaid ? ["#0a6249", "#dcf3ea", "Payé intégralement"] : ["#8a5203", "#fdf0d5", `Reste à payer : ${formatMoney(remaining)}`];
  if (data.cancelled) stamp = ["#5a5670", "#ecebef", "Commande annulée"];

  return `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding-bottom:16px;border-bottom:3px solid #3d42a8;">
      <div style="min-width:0;">
        <div style="font-size:20px;font-weight:800;line-height:1.2;color:#17193f;">${escapeHtml(data.establishmentName || "TailorFlow")}</div>
        ${data.establishmentAddress ? `<div style="font-size:12.5px;color:#5d6180;margin-top:3px;">${escapeHtml(data.establishmentAddress)}</div>` : ""}
        ${data.establishmentPhone ? `<div style="font-size:12.5px;color:#5d6180;">Tél. ${escapeHtml(data.establishmentPhone)}</div>` : ""}
      </div>
      <div style="text-align:right;white-space:nowrap;">
        <div style="font-size:12.5px;color:#5d6180;">Reçu de facturation</div>
        <div style="font-size:15px;font-weight:800;color:#3d42a8;">${escapeHtml(data.invoiceNumber)}</div>
      </div>
    </div>
    <div style="padding:14px 0;font-size:13.5px;border-bottom:1px solid #e3e5f1;">
      ${row("Client", escapeHtml(data.clientName))}
      ${row("Téléphone", escapeHtml(data.clientPhone))}
      ${row("N° commande", escapeHtml(data.orderNumber))}
      ${row("Date de commande", formatDate(data.issuedAt))}
      ${row("Date de remise", formatDate(data.dueDate))}
    </div>
    <div style="padding:14px 0;font-size:13.5px;border-bottom:1px solid #e3e5f1;">
      <div style="font-weight:800;font-size:14.5px;">${escapeHtml(data.garmentDescription)}</div>
      ${data.fabric ? `<div style="color:#5d6180;">${escapeHtml(data.fabric)}</div>` : ""}
      ${row(`${escapeHtml(data.quantity)} × ${formatMoney(data.unitPrice)}`, formatMoney(total))}
    </div>
    <div style="padding:14px 0 4px;font-size:14px;">
      ${row("Total", formatMoney(total), "font-size:16px;")}
      ${row("Montant payé", formatMoney(paid))}
      ${payments}
    </div>
    <div style="margin-top:12px;padding:13px;border-radius:10px;text-align:center;font-weight:800;font-size:15px;color:${stamp[0]};background:${stamp[1]};">${stamp[2]}</div>
    <div style="text-align:center;margin-top:16px;font-size:11.5px;color:#5d6180;">Merci pour votre confiance. Reçu établi avec TailorFlow.</div>`;
}

/** Capture le reçu en image PNG. */
async function renderReceiptBlob(data) {
  if (typeof window.html2canvas !== "function") {
    throw new Error("Module de capture indisponible (html2canvas non chargé).");
  }
  const wrapper = document.createElement("div");
  wrapper.style.cssText =
    "position:fixed;top:0;left:-10000px;width:460px;background:#fff;box-sizing:border-box;" +
    "font-family:Manrope,'Segoe UI',Arial,sans-serif;line-height:1.5;color:#1b1d36;padding:32px;";
  wrapper.innerHTML = receiptInnerHTML(data);
  document.body.appendChild(wrapper);
  try {
    await document.fonts?.ready;
    const canvas = await window.html2canvas(wrapper, { scale: 2, backgroundColor: "#ffffff", logging: false });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Capture du reçu impossible.");
    return blob;
  } finally {
    wrapper.remove();
  }
}

function receiptFileName(data) {
  return `recu-${String(data.invoiceNumber || "facture").replace(/[^\w-]/g, "")}.png`;
}

/** Génère le reçu PNG et le télécharge. */
export async function generateAndDownloadReceipt(data) {
  const blob = await renderReceiptBlob(data);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = receiptFileName(data);
  link.href = url;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Vrai si l'appareil sait partager une image (WhatsApp, email... sur mobile). */
export function canShareReceipt() {
  try {
    return Boolean(navigator.canShare?.({ files: [new File([""], "r.png", { type: "image/png" })] }));
  } catch {
    return false;
  }
}

/** Ouvre le partage du téléphone avec l'image du reçu. */
export async function shareReceipt(data) {
  const blob = await renderReceiptBlob(data);
  const file = new File([blob], receiptFileName(data), { type: "image/png" });
  await navigator.share({ files: [file], title: `Reçu ${data.invoiceNumber}` });
}

/** Affiche le gabarit dans un conteneur de la page (aperçu + impression / PDF). */
export function renderPrintableReceipt(containerEl, data) {
  containerEl.innerHTML = receiptInnerHTML(data);
}

/** Informations d'atelier à partir du profil couturier connecté. */
export function establishmentFromProfile(profile) {
  return {
    name: profile?.establishment_name || profile?.full_name || "TailorFlow",
    phone: profile?.establishment_phone || "",
    address: profile?.establishment_address || "",
  };
}
