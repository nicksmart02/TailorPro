// =============================================================
// TAILORFLOW — Planning hebdomadaire des remises
// =============================================================
import { supabase } from "./supabaseClient.js";
import { requireAuth } from "./auth.js";
import { renderNav } from "./nav.js";
import { icon } from "./icons.js";
import { escapeHtml, isOrderLate, orderStatusBadge, formatDate, formatMoney, dateToISO, todayISO, ORDER_STATUS_LABELS } from "./utils.js";

let weekStart = mondayOf(new Date());
const grid = document.getElementById("planning-grid");

init();

async function init() {
  const profile = await requireAuth();
  if (!profile) return;
  renderNav(profile, "planning");

  const move = (days) => {
    weekStart = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + days);
    loadWeek();
  };
  document.getElementById("prev-week").addEventListener("click", () => move(-7));
  document.getElementById("next-week").addEventListener("click", () => move(7));
  document.getElementById("this-week").addEventListener("click", () => {
    weekStart = mondayOf(new Date());
    loadWeek();
  });
  await Promise.all([loadWeek(), loadLate()]);
}

function mondayOf(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

async function loadWeek() {
  const days = Array.from({ length: 7 }, (_, i) => new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i));
  const from = dateToISO(days[0]);
  const to = dateToISO(days[6]);
  document.getElementById("week-label").textContent =
    `Semaine du ${days[0].toLocaleDateString("fr-FR", { day: "numeric", month: "long" })} au ${days[6].toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}`;

  const { data, error } = await supabase
    .from("orders")
    .select("id, order_number, garment_description, quantity, due_date, status, clients(full_name)")
    .gte("due_date", from)
    .lte("due_date", to)
    .neq("status", "cancelled")
    .order("due_date", { ascending: true });

  if (error) {
    grid.innerHTML = `<p class="error-message">Erreur de chargement du planning.</p>`;
    return;
  }

  const today = todayISO();
  grid.innerHTML = days
    .map((d) => {
      const iso = dateToISO(d);
      const orders = data.filter((o) => o.due_date === iso);
      return `
      <section class="planning-day ${iso === today ? "is-today" : ""}">
        <h2>${d.toLocaleDateString("fr-FR", { weekday: "long" })} <span>${d.getDate()}</span></h2>
        ${
          orders.length
            ? orders
                .map(
                  (o) => `<a class="planning-order st-${o.status} ${isOrderLate(o) ? "is-late" : ""}" href="order-detail.html?id=${o.id}">
              <strong>${escapeHtml(o.clients?.full_name || "—")}</strong>${escapeHtml(o.garment_description)}${o.quantity > 1 ? ` × ${o.quantity}` : ""}
              <br><span class="text-muted">${isOrderLate(o) ? "En retard" : ORDER_STATUS_LABELS[o.status]}</span></a>`
                )
                .join("")
            : `<p class="planning-empty">Aucune remise</p>`
        }
      </section>`;
    })
    .join("");
}

/** Commandes en retard, toutes semaines confondues. */
async function loadLate() {
  const { data } = await supabase
    .from("orders")
    .select("id, order_number, garment_description, due_date, status, total_price, clients(full_name)")
    .in("status", ["pending", "in_progress", "ready"])
    .lt("due_date", todayISO())
    .order("due_date", { ascending: true })
    .limit(50);
  if (!data?.length) return;
  document.getElementById("late-orders").innerHTML = `
    <div class="card">
      <h2 class="card-title text-danger">${icon("alert")} ${data.length} commande${data.length > 1 ? "s" : ""} en retard</h2>
      <div class="list">${data
        .map(
          (o) => `<a class="list-item" href="order-detail.html?id=${o.id}"><div><strong>${escapeHtml(o.clients?.full_name || "—")}</strong> : ${escapeHtml(o.garment_description)}
          <div class="text-muted text-sm">${escapeHtml(o.order_number)} · prévue le ${formatDate(o.due_date)} · ${formatMoney(o.total_price)}</div></div>${orderStatusBadge(o)}</a>`
        )
        .join("")}</div>
    </div>`;
}
