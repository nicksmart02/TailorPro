// =============================================================
// TAILORFLOW — Icônes SVG (trait 2 px, 24 × 24)
// =============================================================

const PATHS = {
  home: '<path d="M3 11 12 4l9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.5-4 3-6 6.5-6s6 2 6.5 6"/><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.4c2 .8 3.2 2.700 3.500 5.600"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c.6-4.500 3.600-7 8-7s7.400 2.500 8 7"/>',
  scissors: '<circle cx="6" cy="6.500" r="2.500"/><circle cx="6" cy="17.500" r="2.500"/><path d="M8.200 8 20 18M8.200 16 20 6"/>',
  shirt: '<path d="M8 3 3 6.500l2 4.500 2-1v11h10V10l2 1 2-4.500L16 3c-.5 1.800-2 3-4 3S8.500 4.800 8 3z"/>',
  calendar: '<rect x="3.500" y="5" width="17" height="15.500" rx="2.500"/><path d="M3.500 10h17M8 3v4M16 3v4"/>',
  receipt: '<path d="M5 3v18l2.300-1.500L9.700 21l2.300-1.500 2.300 1.500 2.400-1.500L19 21V3z"/><path d="M9 8h6M9 12h6"/>',
  chart: '<path d="M4 20V4M4 20h16"/><path d="M8.500 16v-4M13 16V8M17.500 16v-6"/>',
  ruler: '<rect x="2.500" y="8" width="19" height="8" rx="1.500"/><path d="M6.500 8v3M10 8v4M13.500 8v3M17 8v4"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.500"/><rect x="13" y="4" width="7" height="7" rx="1.500"/><rect x="4" y="13" width="7" height="7" rx="1.500"/><rect x="13" y="13" width="7" height="7" rx="1.500"/>',
  store: '<path d="M4 10v10h16V10"/><path d="M3 10 5 4h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z"/><path d="M10 20v-5h4v5"/>',
  star: '<path d="m12 3.500 2.600 5.400 5.900.800-4.300 4.100 1 5.800L12 16.800l-5.200 2.800 1-5.800L3.500 9.700l5.900-.800z"/>',
  settings: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.500"/><circle cx="8" cy="17" r="2.500"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.700.300-1 .800-1 1.700M12 17v.01"/>',
  logout: '<path d="M14 4H5v16h9M10 12h11M17.500 8.500 21 12l-3.500 3.500"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  phone: '<path d="M5 4h4l1.500 4.500L8 10c1 2.500 3 4.500 6 6l1.500-2.500L20 15v4c0 .600-.4 1-1 1C11 20 4 13 4 5c0-.600.4-1 1-1z"/>',
  chat: '<path d="M12 4a8 8 0 0 0-7 11.900L4 20.500l4.700-1A8 8 0 1 0 12 4z"/><path d="M9 10.500h6M9 13.500h4"/>',
  download: '<path d="M12 4v11M7.500 11 12 15.500 16.500 11M4.500 20h15"/>',
  print: '<path d="M7 8V3.500h10V8"/><rect x="3.500" y="8" width="17" height="8.500" rx="2"/><path d="M7 14h10v6.500H7z"/>',
  share: '<circle cx="6" cy="12" r="2.500"/><circle cx="17" cy="6" r="2.500"/><circle cx="17" cy="18" r="2.500"/><path d="m8.300 10.800 6.400-3.500M8.300 13.200l6.400 3.500"/>',
  search: '<circle cx="11" cy="11" r="6.500"/><path d="m16 16 4.500 4.500"/>',
  check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>',
  alert: '<path d="M12 4 2.500 20h19z"/><path d="M12 10v4.500M12 17.300v.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.500M12 7.700v.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.500l3.500 2"/>',
  wallet: '<path d="M4 7.500A2.500 2.500 0 0 1 6.500 5H18v3"/><rect x="4" y="8" width="16.500" height="11.500" rx="2"/><path d="M16.500 13.700v.01"/>',
  pin: '<path d="M12 21c4.500-4.500 7-8 7-11a7 7 0 0 0-14 0c0 3 2.500 6.500 7 11z"/><circle cx="12" cy="10" r="2.500"/>',
  edit: '<path d="m4 20 1-4.500L16 4.500l3.500 3.500L8.500 19z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13.500h10L18 7"/>',
  eye: '<path d="M2.500 12c2.500-4.500 5.700-6.500 9.500-6.500s7 2 9.500 6.500c-2.500 4.500-5.700 6.500-9.500 6.500s-7-2-9.500-6.500z"/><circle cx="12" cy="12" r="3"/>',
  arrowLeft: '<path d="M20 12H4M10 6l-6 6 6 6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
  shield: '<path d="M12 3 4.500 6v6c0 4.500 3 7.500 7.500 9 4.500-1.500 7.500-4.500 7.500-9V6z"/><path d="m8.800 12 2.300 2.300 4.200-4.500"/>',
  bag: '<path d="M5 8h14l1 12.500H4z"/><path d="M8.500 10.500V7a3.500 3.500 0 0 1 7 0v3.500"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.700-5.700L12 7M14 10a4 4 0 0 0-6-.5l-3 3A4 4 0 0 0 10.700 18.200L12 17"/>',
};

/** SVG d'une icône (décorative : masquée aux lecteurs d'écran). */
export function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ""}</svg>`;
}

/** Remplace les <span data-icon="nom"> du HTML statique par leur icône. */
export function hydrateIcons(root = document) {
  root.querySelectorAll("[data-icon]").forEach((el) => {
    el.outerHTML = icon(el.dataset.icon);
  });
}

hydrateIcons();
