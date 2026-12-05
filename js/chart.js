// =============================================================
// TAILORFLOW — Graphique « facturé / encaissé » par mois (SVG, sans dépendance)
// =============================================================
import { escapeHtml, formatMoney } from "./utils.js";

const W = 720;
const H = 250;
const PAD = { top: 12, right: 4, bottom: 30, left: 58 };
const SERIES = [
  { key: "invoiced", label: "Facturé", cls: "series-invoiced" },
  { key: "cashed", label: "Encaissé", cls: "series-cashed" },
];

/** Valeur ronde (1, 2, 2,5 ou 5 × 10^n) immédiatement au-dessus. */
function niceMax(value) {
  if (value <= 0) return 10000;
  const pow = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 2.5, 5, 10].map((m) => m * pow).find((v) => v >= value);
}

function shortAmount(v) {
  if (v >= 1e6) return `${(v / 1e6).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} M`;
  if (v >= 1000) return `${(v / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} k`;
  return String(v);
}

const monthLabel = (iso, style) => new Date(iso.slice(0, 10) + "T00:00:00").toLocaleDateString("fr-FR", style === "long" ? { month: "long", year: "numeric" } : { month: "short" });

/**
 * @param {HTMLElement} container
 * @param {Array<{month:string, invoiced:number, cashed:number}>} rows
 */
export function renderRevenueChart(container, rows) {
  const max = niceMax(Math.max(...rows.map((r) => Math.max(Number(r.invoiced), Number(r.cashed)))));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const band = plotW / rows.length;
  const barW = Math.min(26, band / 3.4);
  const y = (v) => PAD.top + plotH - (v / max) * plotH;

  const bar = (x, v, cls) => {
    const h = Math.max(0, (v / max) * plotH);
    if (h < 0.5) return "";
    const r = Math.min(4, h);
    const top = PAD.top + plotH - h;
    return `<path class="${cls}" d="M${x} ${PAD.top + plotH}V${top + r}q0 ${-r} ${r} ${-r}h${barW - 2 * r}q${r} 0 ${r} ${r}V${PAD.top + plotH}z"/>`;
  };

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  const grid = ticks
    .map((t) => `<line class="grid-line" x1="${PAD.left}" x2="${W - PAD.right}" y1="${y(t)}" y2="${y(t)}"/><text x="${PAD.left - 10}" y="${y(t) + 4}" text-anchor="end">${shortAmount(t)}</text>`)
    .join("");

  const groups = rows
    .map((r, i) => {
      const cx = PAD.left + band * i + band / 2;
      return `${bar(cx - barW - 1, Number(r.invoiced), SERIES[0].cls)}${bar(cx + 1, Number(r.cashed), SERIES[1].cls)}
        <text x="${cx}" y="${H - 8}" text-anchor="middle">${escapeHtml(monthLabel(r.month))}</text>
        <rect class="hit" data-i="${i}" x="${PAD.left + band * i}" y="${PAD.top}" width="${band}" height="${plotH}" tabindex="0"
          role="img" aria-label="${escapeHtml(monthLabel(r.month, "long"))} : facturé ${formatMoney(r.invoiced)}, encaissé ${formatMoney(r.cashed)}"/>`;
    })
    .join("");

  container.innerHTML = `
    <div class="chart-legend">${SERIES.map((s) => `<span><i class="${s.cls}"></i>${s.label}</span>`).join("")}<span>en FCFA</span></div>
    <div class="chart-wrap">
      <svg viewBox="0 0 ${W} ${H}" aria-label="Montants facturés et encaissés par mois">${grid}${groups}</svg>
      <div class="chart-tooltip" hidden></div>
    </div>
    <details class="chart-table"><summary>Voir les chiffres</summary>
      <table class="data-table"><thead><tr><th>Mois</th><th>Facturé</th><th>Encaissé</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td data-label="Mois">${escapeHtml(monthLabel(r.month, "long"))}</td><td data-label="Facturé" class="num">${formatMoney(r.invoiced)}</td><td data-label="Encaissé" class="num">${formatMoney(r.cashed)}</td></tr>`).join("")}
      </tbody></table></details>`;

  const tip = container.querySelector(".chart-tooltip");
  const show = (el) => {
    const r = rows[Number(el.dataset.i)];
    const i = Number(el.dataset.i);
    tip.innerHTML = `<b>${escapeHtml(monthLabel(r.month, "long"))}</b>Facturé : ${formatMoney(r.invoiced)}<br>Encaissé : ${formatMoney(r.cashed)}`;
    const left = ((PAD.left + band * i + band / 2) / W) * 100;
    tip.style.left = `${Math.min(84, Math.max(18, left))}%`;
    tip.style.top = `${(Math.max(y(Math.max(Number(r.invoiced), Number(r.cashed))), 70) / H) * 100}%`;
    tip.hidden = false;
  };
  container.querySelectorAll(".hit").forEach((el) => {
    el.addEventListener("pointerenter", () => show(el));
    el.addEventListener("focus", () => show(el));
    el.addEventListener("pointerleave", () => (tip.hidden = true));
    el.addEventListener("blur", () => (tip.hidden = true));
  });
}
