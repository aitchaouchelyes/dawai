// Chargé par components/LegacyApp.tsx (après le rendu de la page)
const auDemarrage = (f) => (document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", f) : f());
// =====================================================================
//  SAYDALITI — Outils communs (app client + espace pharmacien)
// =====================================================================

const $ = (s) => document.querySelector(s);
const norm = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const heure = (iso) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

// Données chargées depuis DB (db.js)
let MEDICINES = [];
let PHARMACIES = [];
let STOCK = {}; // { phId: { medId: "dispo"|"limite"|"rupture" } }
let STOCK_MAJ = {}; // { phId: ISO de la dernière mise à jour }

async function chargerDonnees() {
  const [meds, phs, stocks] = await Promise.all([DB.medicaments(), DB.pharmacies(), DB.stocks()]);
  MEDICINES = meds;
  PHARMACIES = phs;
  STOCK = {};
  STOCK_MAJ = {};
  for (const p of phs) {
    STOCK[p.id] = {};
    let last = null;
    for (const [medId, v] of Object.entries(stocks[p.id] || {})) {
      STOCK[p.id][medId] = v.statut;
      if (v.maj && (!last || v.maj > last)) last = v.maj;
    }
    STOCK_MAJ[p.id] = last;
  }
}

// Téléphone algérien : mobile 05/06/07 + 8 chiffres, ou fixe 0XX + 6 chiffres
const TEL_DZ = /^(?:\+213|00213|0)(?:[567]\d{8}|[2-4]\d{7})$/;
const telNettoye = (t) => (t || "").replace(/[\s.()-]/g, "");
const telInternational = (t) => telNettoye(t).replace(/^00213/, "+213").replace(/^0/, "+213");
const telLocal = (t) => (t || "").replace(/^\+213/, "0").replace(/^(0[567])(\d{2})(\d{2})(\d{2})(\d{2})$/, "$1$2 $3 $4 $5").replace(/^(0[2-4]\d)(\d{2})(\d{2})(\d{2})$/, "$1 $2 $3 $4");

// Services proposés par les pharmacies (profil)
const SERVICES = {
  tension: { label: "Prise de tension", get ico() { return ic("tension", 14); } },
  glycemie: { label: "Test de glycémie", get ico() { return ic("glycemie", 14); } },
  livraison: { label: "Livraison à domicile", get ico() { return ic("livraison", 14); } },
  para: { label: "Parapharmacie", get ico() { return ic("para", 14); } },
  ortho: { label: "Orthopédie", get ico() { return ic("ortho", 14); } },
  bebe: { label: "Espace bébé", get ico() { return ic("bebe", 14); } },
  injection: { label: "Injections / pansements", get ico() { return ic("injection", 14); } },
  conseil: { label: "Conseil nutrition", get ico() { return ic("conseil", 14); } },
};

// Ouverte maintenant ? (garde = 24h/24 ; vendredi fermé si coché)
function etatOuverture(p, d = new Date()) {
  if (p.garde) return { ouvert: true, texte: "De garde · ouverte 24h/24" };
  const [ho, mo] = (p.ouverture || "08:30").split(":").map(Number);
  const [hf, mf] = (p.fermeture || "20:00").split(":").map(Number);
  const min = d.getHours() * 60 + d.getMinutes();
  const vendredi = d.getDay() === 5;
  const fmt = (h, m) => `${h}h${m ? String(m).padStart(2, "0") : ""}`;
  if (vendredi && p.vendrediFerme) return { ouvert: false, texte: "Fermée le vendredi" };
  if (min >= ho * 60 + mo && min < hf * 60 + mf) return { ouvert: true, texte: `Ouverte · ferme à ${fmt(hf, mf)}` };
  return { ouvert: false, texte: `Fermée · ouvre à ${fmt(ho, mo)}` };
}

// Moyenne des avis
function resumeAvis(liste) {
  if (!liste.length) return { moyenne: null, nombre: 0 };
  return { moyenne: liste.reduce((s, a) => s + a.note, 0) / liste.length, nombre: liste.length };
}
// Note sur 5 en étoiles Lucide (pleines / vides)
const etoiles = (n, taille = 14) => {
  const pleines = Math.round(n);
  return `<span class="stars-row" role="img" aria-label="${pleines} sur 5">${[1, 2, 3, 4, 5]
    .map((i) => ic("star", taille, i <= pleines ? "star-on" : "star-off"))
    .join("")}</span>`;
};
const fmtNote = (n) => n.toFixed(1).replace(".", ",");

const STATUS = {
  dispo: { label: "Disponible", cls: "ok" },
  limite: { label: "Stock limité", cls: "warn" },
  rupture: { label: "Rupture", cls: "ko" },
};
const RESA_STATUTS = {
  attente: { label: "En préparation", cls: "night" },
  prete: { label: "Prête à retirer", cls: "ok" },
  retiree: { label: "Retirée", cls: "muted" },
  annulee: { label: "Annulée", cls: "ko" },
};

// Icônes Lucide (rendues par components/icones.ts, exposées dans window.LUCIDE)
function ic(nom, taille = 16, classe = "") {
  const svg = (window.LUCIDE || {})[nom];
  if (!svg) return "";
  return svg
    .replace(/width="24" height="24"/, `width="${taille}" height="${taille}"`)
    .replace('class="lucide', `class="ic ${classe} lucide`);
}
const ICONS = {
  get moon() { return ic("moon", 18); },
  get moonSm() { return ic("moon", 12); },
  get sun() { return ic("sun", 18); },
};

function toast(html, ms = 3800) {
  const t = $("#toast");
  t.innerHTML = html;
  t.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), ms);
}

// ---------------------------------------------------------------------
//  Modale générique
// ---------------------------------------------------------------------
let modalOnClose = null;
function openModal(html, { onClose = null, dismissable = true, large = false } = {}) {
  $("#modal-card").innerHTML = html;
  $("#modal-card").classList.toggle("large", large);
  $("#modal").classList.remove("hidden");
  $("#modal").dataset.dismissable = dismissable ? "1" : "";
  modalOnClose = onClose;
}
function closeModal() {
  $("#modal").classList.add("hidden");
  const cb = modalOnClose;
  modalOnClose = null;
  cb && cb();
}
auDemarrage(() => {
  $("#modal").addEventListener("click", (e) => {
    if (e.target.id === "modal" && $("#modal").dataset.dismissable) closeModal();
  });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#modal").classList.contains("hidden") && $("#modal").dataset.dismissable) closeModal();
});

// ---------------------------------------------------------------------
//  Catalogue : retrouver un médicament à partir d'un texte libre
//  (nom lu par l'agent IA, tapé par l'utilisateur ou ligne de CSV)
// ---------------------------------------------------------------------
function trouverDansCatalogue(texte, molecule = "", catalogue = MEDICINES) {
  const words = (t) => norm(t).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 1);
  const q = words(texte);
  if (!q.length && !molecule) return null;
  const exact = catalogue.find((m) => m.id === norm(texte).trim() || norm(m.name) === norm(texte).trim());
  if (exact) return exact;
  let best = null, bestScore = 0;
  for (const m of catalogue) {
    const nameW = words(m.name), molW = words(m.molecule);
    let score = 0;
    for (const w of q) {
      if (nameW.includes(w)) score += /^\d/.test(w) ? 1 : 3; // marque > dosage
      else if (nameW.some((x) => x.startsWith(w) || w.startsWith(x))) score += 2;
      else if (molW.includes(w)) score += 1;
    }
    // pénalise les dosages différents (ex. Doliprane 500 vs 1000)
    const dq = q.filter((w) => /^\d/.test(w)), dm = nameW.filter((w) => /^\d/.test(w));
    if (dq.length && dm.length && !dq.some((d) => dm.includes(d))) score -= 2;
    if (molecule && norm(m.molecule).includes(norm(molecule))) score += 1;
    if (score > bestScore) (best = m), (bestScore = score);
  }
  return bestScore >= 2 ? best : null;
}

// ---------------------------------------------------------------------
//  QR code de retrait
//  Contenu : SAYDALITI:<id de réservation>:<code>
// ---------------------------------------------------------------------
const qrContenu = (resa) => `SAYDALITI:${resa.id}:${resa.code}`;
function lireContenuQR(texte) {
  const m = /^SAYDALITI:([0-9a-f-]{36}):(SAY-[A-Z0-9]{4,8})$/i.exec((texte || "").trim());
  return m ? { id: m[1].toLowerCase(), code: m[2].toUpperCase() } : null;
}
function qrSvg(texte, taille = 220) {
  if (typeof qrcode === "undefined") return `<div class="qr-fallback">${esc(texte)}</div>`;
  const qr = qrcode(0, "M");
  qr.addData(texte);
  qr.make();
  const n = qr.getModuleCount(), m = 2, total = n + m * 2;
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + m},${r + m}h1v1h-1z`;
  return `<svg class="qr" viewBox="0 0 ${total} ${total}" width="${taille}" height="${taille}" shape-rendering="crispEdges" role="img" aria-label="QR code de retrait"><rect width="${total}" height="${total}" fill="#fff"/><path d="${d}" fill="#0f1f1a"/></svg>`;
}

// Thème jour / nuit
const themeState = { dark: (() => { const h = new Date().getHours(); return h >= 20 || h < 7; })() };
function applyTheme() {
  document.body.classList.toggle("dark", themeState.dark);
  $("#theme-toggle").innerHTML = themeState.dark ? ICONS.sun : ICONS.moon;
}
auDemarrage(() => {
  $("#theme-toggle").addEventListener("click", () => {
    themeState.dark = !themeState.dark;
    applyTheme();
  });
  applyTheme();
});
