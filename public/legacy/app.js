// =====================================================================
//  SAYDALITI — App patient (compte obligatoire : sinon retour à /compte)
//  Données : db.js · Outils : commun.js · IA : agent.js
// =====================================================================

const MAX_RADIUS = 50; // km
const PAYS = { center: [35.6, 3.2], zoom: 6 }; // nord de l'Algérie

const state = {
  med: null,
  gardeOnly: true,
  user: null, // [lat, lng] quand la localisation est activée
  located: false,
  radius: MAX_RADIUS,
  sansLimite: false, // true = ignorer le rayon (aucune pharmacie à moins de 50 km)
  selected: null,
  mesResa: [],
  patient: null, // compte patient connecté
  avis: {}, // { [pharmacieId]: [avis] }
};

const resumePh = (id) => resumeAvis(state.avis[id] || []);
async function chargerAvis() {
  state.avis = {};
  for (const a of await DB.avis()) (state.avis[a.pharmacieId] ||= []).push(a);
}

// ---------------------------------------------------------------------
//  Outils
// ---------------------------------------------------------------------
function distanceKm([lat1, lon1], [lat2, lon2]) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const fmtKm = (d) => (d == null ? "" : d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(1).replace(".", ",")} km`);
const carMin = (d) => Math.max(2, Math.round(((d * 1.3) / 25) * 60));
const walkMin = (d) => Math.round(((d * 1.3) / 5) * 60);
const itineraire = (p) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`;

function withInfo(p, med = state.med) {
  return {
    ...p,
    dist: state.user ? distanceKm(state.user, [p.lat, p.lng]) : null,
    status: med ? STOCK[p.id]?.[med.id] || "rupture" : null,
  };
}

// Pharmacies (dans le rayon si la position est connue), rupture en bas, puis distance
function pharmaciesWithInfo({ gardeOnly = state.gardeOnly, med = state.med, radius = state.radius } = {}) {
  let list = PHARMACIES.map((p) => withInfo(p, med));
  if (state.user && !state.sansLimite) list = list.filter((p) => p.dist <= radius);
  if (gardeOnly) list = list.filter((p) => p.garde);
  list.sort((a, b) => {
    if (med) {
      const ra = a.status === "rupture" ? 1 : 0, rb = b.status === "rupture" ? 1 : 0;
      if (ra !== rb) return ra - rb;
    }
    if (state.user) return a.dist - b.dist;
    return (a.ville || "").localeCompare(b.ville || "") || a.name.localeCompare(b.name);
  });
  return list;
}

// ---------------------------------------------------------------------
//  Carte
// ---------------------------------------------------------------------
const map = L.map("map", { zoomControl: false }).setView(PAYS.center, PAYS.zoom);
L.control.zoom({
  position: "topright",
  zoomInText: ic("plus", 18),
  zoomOutText: ic("minus", 18),
  zoomInTitle: "Zoomer",
  zoomOutTitle: "Dézoomer",
}).addTo(map);
// Bouton « ma position » rangé juste sous le zoom, dans le coin haut droit
const PositionControl = L.Control.extend({
  onAdd() {
    const b = $("#locate");
    L.DomEvent.disableClickPropagation(b);
    return b;
  },
});
new PositionControl({ position: "topright" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: "&copy; OpenStreetMap",
  maxZoom: 19,
}).addTo(map);

const userMarker = L.marker(PAYS.center, {
  icon: L.divIcon({ className: "", html: '<div class="me-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
  zIndexOffset: 1000,
}).bindTooltip("Vous êtes ici", { direction: "top", offset: [0, -10] });
const radiusCircle = L.circle(PAYS.center, {
  radius: state.radius * 1000,
  color: "#0e9f6e", weight: 1.5, dashArray: "6 6", fillColor: "#0e9f6e", fillOpacity: 0.04, interactive: false,
});

function updateUserGraphics() {
  if (!state.user) {
    userMarker.remove();
    radiusCircle.remove();
    return;
  }
  userMarker.setLatLng(state.user).addTo(map);
  if (state.sansLimite) radiusCircle.remove();
  else radiusCircle.setLatLng(state.user).setRadius(state.radius * 1000).addTo(map);
}

const markersLayer = L.layerGroup().addTo(map);
function renderMarkers(list) {
  markersLayer.clearLayers();
  for (const p of list) {
    const cls = p.status ? STATUS[p.status].cls : "neutral";
    const html = `<div class="pin ${cls} ${p.garde ? "night-pin" : ""} ${state.selected === p.id ? "active" : ""}"><span>${ic(p.garde ? "moon" : "cross", 15)}</span></div>`;
    L.marker([p.lat, p.lng], {
      icon: L.divIcon({ className: "", html, iconSize: [34, 34], iconAnchor: [17, 34] }),
      zIndexOffset: state.selected === p.id ? 900 : 0,
    })
      .on("click", () => selectPharmacy(p.id))
      .bindTooltip(esc(p.name), { direction: "top", offset: [0, -34] })
      .addTo(markersLayer);
  }
}

function fitToResults(list = pharmaciesWithInfo()) {
  const pts = (state.med ? list.filter((p) => p.status !== "rupture") : list).map((p) => [p.lat, p.lng]);
  if (state.user) {
    if (!pts.length) return map.flyTo(state.user, 11, { duration: 0.7 });
    pts.push(state.user);
  } else if (!pts.length) {
    return map.flyTo(PAYS.center, PAYS.zoom, { duration: 0.7 });
  }
  map.flyToBounds(pts, { padding: [60, 60], maxZoom: 15, duration: 0.8 });
}

// ---------------------------------------------------------------------
//  Rendu : localisation, liste, bannière
// ---------------------------------------------------------------------
function renderLocStatus() {
  const el = $("#loc-status");
  $("#radius").disabled = !state.user;
  $(".radius-box").classList.toggle("off", !state.user);
  if (state.located) {
    el.className = "loc-status on";
    el.innerHTML = `${ic("locate", 14)} Votre position`;
  } else {
    el.className = "loc-status";
    el.innerHTML = `${ic("pin", 14)} Position non activée · <button class="link-btn" id="loc-activate">Activer</button>`;
    $("#loc-activate").onclick = () => requestLocation();
  }
}

function render() {
  renderLocStatus();
  const list = pharmaciesWithInfo();
  renderMarkers(list);
  renderBanner(list);

  $("#results-count").textContent = `${list.length} pharmacie${list.length > 1 ? "s" : ""} · ${
    !state.user ? "toutes" : state.sansLimite ? "sans limite de distance" : `≤ ${state.radius} km`
  }`;
  $("#radius-val").textContent = state.sansLimite ? "sans limite" : `${state.radius} km`;

  const ul = $("#list");
  if (!list.length) {
    const nbDans = (km) => (state.user ? PHARMACIES.filter((p) => distanceKm(state.user, [p.lat, p.lng]) <= km).length : PHARMACIES.length);
    const personne = state.user && nbDans(MAX_RADIUS) === 0; // aucune pharmacie du tout à moins de 50 km
    ul.innerHTML = personne
      ? `<li class="empty empty-far">
          <div class="modal-icon">${ic("map", 26)}</div>
          <strong>Aucune pharmacie partenaire à moins de ${MAX_RADIUS} km de vous.</strong><br/>
          <span class="small">Saydaliti n'est pas encore disponible dans votre zone : les pharmacies de test sont dans le nord de l'Algérie.</span>
          <div class="modal-actions">
            <button class="btn" id="test-here">${ic("test", 16)} Créer des pharmacies de test autour de moi</button>
            <button class="btn ghost" id="no-limit">Voir toutes les pharmacies (sans limite de distance)</button>
          </div>
        </li>`
      : `<li class="empty">
          Aucune pharmacie ${state.gardeOnly ? "de garde " : ""}${state.user ? `dans un rayon de ${state.radius} km` : "trouvée"}.<br/><br/>
          ${
            state.user && state.radius < MAX_RADIUS && nbDans(MAX_RADIUS) > 0 && !state.gardeOnly
              ? `<button class="btn" id="widen">Élargir à ${MAX_RADIUS} km</button>`
              : state.gardeOnly
              ? `<button class="btn" id="show-all-empty">Voir aussi les pharmacies hors garde</button>`
              : state.radius < MAX_RADIUS
              ? `<button class="btn" id="widen">Élargir à ${MAX_RADIUS} km</button>`
              : ""
          }
        </li>`;
    $("#widen") && ($("#widen").onclick = () => setRadius(MAX_RADIUS));
    $("#show-all-empty") && ($("#show-all-empty").onclick = () => setFilter("all"));
    $("#no-limit") && ($("#no-limit").onclick = () => {
      state.sansLimite = true;
      updateUserGraphics();
      render();
      fitToResults();
    });
    $("#test-here") && ($("#test-here").onclick = creerPharmaciesDeTestIci);
    return;
  }
  ul.innerHTML = list
    .slice(0, 60)
    .map((p, i) => {
      const st = p.status ? STATUS[p.status] : null;
      return `
      <li class="card ${state.selected === p.id ? "active" : ""} ${p.status === "rupture" ? "dim" : ""}"
          data-id="${esc(p.id)}" style="animation-delay:${Math.min(i, 10) * 30}ms">
        <div class="card-name">${esc(p.name)}</div>
        <div class="card-right">
          <div class="card-dist">${p.dist != null ? fmtKm(p.dist) : esc(p.ville)}</div>
          ${st ? `<span class="badge ${st.cls}">${st.label}</span>` : ""}
        </div>
        <div class="card-sub">
          ${esc(p.quartier)}${p.dist != null ? ` · ${esc(p.ville)}` : ""}
          ${p.garde ? `<span class="badge night">${ICONS.moonSm} De garde</span>` : `<span class="${etatOuverture(p).ouvert ? "open-txt" : "closed-txt"}">· ${esc(etatOuverture(p).texte)}</span>`}
          ${resumePh(p.id).nombre ? `<span class="rating-sm">${ic("star", 12, "star-on")} ${fmtNote(resumePh(p.id).moyenne)}</span>` : ""}
        </div>
      </li>`;
    })
    .join("");
  ul.querySelectorAll(".card").forEach((el) => el.addEventListener("click", () => selectPharmacy(el.dataset.id)));
}

function equivalentsFor(med) {
  return MEDICINES.filter((m) => m.molecule === med.molecule && m.id !== med.id)
    .map((m) => {
      const l = pharmaciesWithInfo({ med: m }).filter((p) => p.status !== "rupture");
      return { m, count: l.length, nearest: l[0] };
    })
    .filter((a) => a.count > 0)
    .sort((a, b) => (a.nearest.dist ?? 0) - (b.nearest.dist ?? 0) || b.count - a.count);
}

function renderBanner(list) {
  const b = $("#banner");
  if (!state.med) return (b.innerHTML = "");
  // Aucune pharmacie dans la zone : ce n'est pas une rupture, la liste explique quoi faire
  if (!pharmaciesWithInfo({ gardeOnly: false }).length) return (b.innerHTML = "");
  const med = state.med;
  const avail = list.filter((p) => p.status !== "rupture");
  const where = state.gardeOnly ? "de garde" : "";
  const zone = state.user ? `≤ ${state.radius} km` : "toute l'Algérie";

  if (avail.length) {
    const nearest = avail[0];
    b.innerHTML = `
      <div class="banner ok">
        <div class="banner-title">${ic("check-circle", 18)} ${avail.length} pharmacie${avail.length > 1 ? "s" : ""} ${where} ${avail.length > 1 ? "ont" : "a"} ce médicament</div>
        ${
          nearest.dist != null
            ? `La plus proche : <strong>${esc(nearest.name)}</strong>, à ${fmtKm(nearest.dist)} (≈ ${carMin(nearest.dist)} min en voiture).`
            : `Activez votre localisation pour voir la plus proche de vous.`
        }
        <div style="margin-top:8px">${
          nearest.dist != null
            ? `<button class="link-btn" id="go-nearest">Voir la plus proche ${ic("arrow-right", 14)}</button>`
            : `<button class="link-btn" id="go-locate">${ic("locate", 14)} Activer ma localisation</button>`
        }</div>
      </div>`;
    $("#go-nearest") && ($("#go-nearest").onclick = () => selectPharmacy(nearest.id));
    $("#go-locate") && ($("#go-locate").onclick = () => requestLocation());
    return;
  }

  const alts = equivalentsFor(med);
  const elsewhere = state.gardeOnly ? pharmaciesWithInfo({ gardeOnly: false }).filter((p) => p.status !== "rupture") : [];

  b.innerHTML = `
    <div class="banner ko">
      <div class="banner-title">${ic("alerte", 18)} ${esc(med.name)} : rupture ${state.gardeOnly ? "dans les pharmacies de garde" : "partout"} (${zone})</div>
      ${
        alts.length
          ? `Bonne nouvelle : il existe un <strong>équivalent</strong> avec la même molécule (${esc(med.molecule)}).
             <div class="alt-list">
               ${alts
                 .map(
                   (a) => `
                 <div class="alt">
                   <div>
                     <div class="alt-name">${esc(a.m.name)} ${a.m.generique ? '<span class="tag">Générique</span>' : ""}</div>
                     <div class="alt-meta">${a.count} pharmacie${a.count > 1 ? "s" : ""}${a.nearest.dist != null ? ` · la plus proche à ${fmtKm(a.nearest.dist)}` : ""}</div>
                   </div>
                   <button class="btn" data-alt="${esc(a.m.id)}">Voir</button>
                 </div>`
                 )
                 .join("")}
             </div>
             <p class="small muted" style="margin:10px 0 0">Demandez toujours l'avis du pharmacien avant de changer de médicament.</p>`
          : `Aucun équivalent disponible pour l'instant.`
      }
      ${
        elsewhere.length
          ? `<div style="margin-top:10px"><button class="link-btn" id="show-all">Voir ${elsewhere.length} pharmacie(s) hors garde qui l'ont</button></div>`
          : ""
      }
    </div>`;
  b.querySelectorAll("[data-alt]").forEach((btn) =>
    btn.addEventListener("click", () => selectMed(MEDICINES.find((m) => m.id === btn.dataset.alt)))
  );
  $("#show-all") && ($("#show-all").onclick = () => setFilter("all"));
}

// ---------------------------------------------------------------------
//  Fiche pharmacie
// ---------------------------------------------------------------------
function findReservation(phId, medId) {
  return state.mesResa.find(
    (r) => r.pharmacieId === phId && r.medicamentId === medId && !["retiree", "annulee"].includes(r.statut)
  );
}

function majLabel(phId) {
  const iso = STOCK_MAJ[phId];
  if (!iso) return "";
  const min = Math.round((Date.now() - new Date(iso)) / 60000);
  if (min < 1) return "Stock mis à jour à l'instant";
  if (min < 60) return `Stock mis à jour il y a ${min} min`;
  if (min < 24 * 60) return `Stock mis à jour à ${heure(iso)}`;
  return "";
}

function selectPharmacy(id, { fly = true } = {}) {
  const base = PHARMACIES.find((x) => x.id === id);
  if (!base) return closeDetail();
  state.selected = id;
  const p = withInfo(base);
  if (fly) map.flyTo([p.lat, p.lng], 15, { duration: 0.7 });
  render();
  if (fly) document.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });

  const st = p.status ? STATUS[p.status] : null;
  const canBook = state.med && p.status !== "rupture";
  const resa = state.med && findReservation(p.id, state.med.id);
  const maj = majLabel(p.id);
  const d = $("#detail");
  d.innerHTML = `
    <div class="detail-head">
      <div>
        <div class="detail-name">${esc(p.name)}</div>
        <div class="detail-addr">${esc(p.address)}, ${esc(p.quartier)} · ${esc(p.ville)}</div>
      </div>
      <button class="close-btn" id="close-detail" aria-label="Fermer">${ic("x", 18)}</button>
    </div>
    <div class="detail-row">
      ${p.garde ? `<span class="badge night">${ICONS.moonSm} De garde · 24h/24</span>` : `<span class="badge ${etatOuverture(p).ouvert ? "ok" : "ko"}">${esc(etatOuverture(p).texte)}</span>`}
      ${(() => {
        const r = resumePh(p.id);
        return r.nombre ? `<button class="rating-btn" id="see-avis" title="Voir les avis">${etoiles(r.moyenne)} ${fmtNote(r.moyenne)} <span class="muted">(${r.nombre} avis)</span></button>` : `<span class="small muted">Pas encore d'avis</span>`;
      })()}
    </div>
    ${p.annonce?.texte ? `<div class="annonce">${ic("megaphone", 16)}<span>${esc(p.annonce.texte)}</span></div>` : ""}
    ${(p.services || []).length ? `<div class="services-row">${p.services.filter((k) => SERVICES[k]).map((k) => `<span class="service-chip">${SERVICES[k].ico} ${esc(SERVICES[k].label)}</span>`).join("")}</div>` : ""}
    ${
      p.dist != null
        ? `<div class="eta" style="margin-bottom:14px"><span>${ic("pin", 14)} ${fmtKm(p.dist)}</span><span>${ic("car", 14)} ${carMin(p.dist)} min</span><span>${ic("walk", 14)} ${walkMin(p.dist)} min</span></div>`
        : ""
    }
    ${
      st
        ? `<div class="stock-box">
             <div><div class="stock-med">${esc(state.med.name)}</div><div class="stock-mol">${esc(state.med.molecule)} · ${esc(state.med.form)}</div>${maj ? `<div class="stock-maj">${ic("check", 13)} ${maj}</div>` : ""}</div>
             <span class="badge ${st.cls}">${st.label}</span>
           </div>`
        : ""
    }
    <div class="detail-actions">
      ${
        state.med
          ? resa
            ? `<button class="btn full" id="see-qr">${ic(resa.statut === "prete" ? "package-check" : "qr", 17)} ${resa.statut === "prete" ? "Prête à retirer" : "Réservé"} · voir mon QR code</button>`
            : `<button class="btn full" id="book" ${canBook ? "" : "disabled"}>${canBook ? `${ic("reserver", 17)} Réserver` : "Indisponible ici"}</button>`
          : ""
      }
      <a class="btn ghost" target="_blank" rel="noopener" href="${itineraire(p)}">${ic("navigation", 16)} Itinéraire</a>
      <a class="btn ghost" href="tel:${esc(p.phone)}">${ic("phone", 16)} Appeler</a>
      ${p.whatsapp ? `<a class="btn ghost wa" target="_blank" rel="noopener" href="https://wa.me/${esc(telInternational(p.whatsapp).replace(/\D/g, ""))}">${ic("whatsapp", 16)} WhatsApp</a>` : ""}
    </div>`;
  d.classList.remove("hidden");
  $("#see-avis") && ($("#see-avis").onclick = () => openAvis(p));
  $("#close-detail").onclick = closeDetail;
  $("#book") && canBook && ($("#book").onclick = () => openReservation(p));
  $("#see-qr") && ($("#see-qr").onclick = () => showReservationQR(resa));
}

function closeDetail() {
  state.selected = null;
  $("#detail").classList.add("hidden");
  render();
}

// ---------------------------------------------------------------------
//  Localisation
// ---------------------------------------------------------------------
function openLocationModal() {
  openModal(`
    <div class="modal-icon">${ic("locate", 26)}</div>
    <h2 class="modal-title">Activer votre localisation</h2>
    <p class="modal-sub">Saydaliti utilise votre position pour trouver les pharmacies <strong>dans un rayon de ${MAX_RADIUS} km</strong> autour de vous et calculer le trajet. Elle n'est ni enregistrée ni partagée.</p>
    <div class="modal-actions">
      <button class="btn" id="loc-yes">${ic("locate", 17)} Activer ma localisation</button>
      <button class="btn ghost" id="loc-no">Plus tard (voir toutes les pharmacies)</button>
    </div>`);
  $("#loc-yes").onclick = () => {
    closeModal();
    requestLocation();
  };
  $("#loc-no").onclick = closeModal;
}

function requestLocation({ silent = false } = {}) {
  if (!navigator.geolocation) return toast("La géolocalisation n'est pas disponible sur cet appareil.");
  const btn = $("#locate");
  btn.classList.add("loading");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      btn.classList.remove("loading");
      state.user = [pos.coords.latitude, pos.coords.longitude];
      state.located = true;
      updateUserGraphics();
      render();
      fitToResults();
      const n = pharmaciesWithInfo({ gardeOnly: false, radius: MAX_RADIUS }).length;
      if (!n) toast(`Aucune pharmacie partenaire à moins de ${MAX_RADIUS} km de vous pour l'instant.`, 5000);
      else if (!silent) toast(`${ic("locate", 15)} Position activée : ${n} pharmacie${n > 1 ? "s" : ""} à moins de ${MAX_RADIUS} km.`);
    },
    (err) => {
      btn.classList.remove("loading");
      if (silent) return;
      if (err.code === err.PERMISSION_DENIED)
        toast("Localisation refusée. Autorisez-la dans le navigateur (icône du cadenas à gauche de l'adresse), puis réessayez.", 6000);
      else toast("Position introuvable pour le moment. Réessayez dans un instant.");
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
  );
}
$("#locate").addEventListener("click", () => requestLocation());

// ---------------------------------------------------------------------
//  Rayon de recherche (1 à 50 km, actif quand la position est connue)
// ---------------------------------------------------------------------
// Démo : crée 8 pharmacies de test autour de la position (pour tester partout)
async function creerPharmaciesDeTestIci() {
  if (!state.user) return;
  const [lat, lng] = state.user;
  const noms = ["Pharmacie Ennasr", "Pharmacie Essalam", "Pharmacie Ibn Rochd", "Pharmacie El Amal", "Pharmacie Avicenne", "Pharmacie Errahma", "Pharmacie du Centre", "Pharmacie El Hayat"];
  const t = Date.now().toString(36);
  const pharmacies = noms.map((name, i) => {
    const d = 0.6 + i * 1.7; // km
    const a = (i * 137.5 * Math.PI) / 180;
    return {
      id: `test-${t}-${i + 1}`,
      name,
      ville: "Autour de vous",
      quartier: `Test ${i + 1}`,
      address: "Adresse de test",
      lat: lat + (d / 111) * Math.cos(a),
      lng: lng + (d / (111 * Math.cos((lat * Math.PI) / 180))) * Math.sin(a),
      phone: "+21321900" + String(100 + i),
      garde: i % 2 === 0,
      autorisation: "TEST",
    };
  });
  const stocks = {};
  for (const p of pharmacies) {
    stocks[p.id] = {};
    for (const m of MEDICINES) {
      const r = seeded(p.id + "|" + m.id);
      stocks[p.id][m.id] = r > 0.38 ? "dispo" : r > 0.2 ? "limite" : "rupture";
    }
    stocks[p.id]["augmentin-1g"] = "rupture";
    stocks[p.id]["doliprane-1000"] = "dispo";
  }
  stocks[pharmacies[1].id]["amox-clav-1g"] = "dispo";
  stocks[pharmacies[4].id]["amox-clav-1g"] = "dispo";
  await DB.ajouterPharmaciesDeTest(pharmacies, stocks);
  await chargerDonnees();
  state.sansLimite = false;
  updateUserGraphics();
  render();
  fitToResults();
  toast(ic("test", 15) + " 8 pharmacies de test créées autour de vous (dans ce navigateur seulement).", 5000);
}

function setRadius(km, { fit = true } = {}) {
  state.sansLimite = false;
  state.radius = Math.max(1, Math.min(MAX_RADIUS, km));
  $("#radius").value = state.radius;
  $("#radius-val").textContent = `${state.radius} km`;
  updateUserGraphics();
  render();
  if (fit) fitToResults();
}
$("#radius").addEventListener("input", (e) => {
  $("#radius-val").textContent = `${e.target.value} km`;
  radiusCircle.setRadius(e.target.value * 1000);
});
$("#radius").addEventListener("change", (e) => setRadius(+e.target.value));

// ---------------------------------------------------------------------
//  Réservation + QR code de retrait
// ---------------------------------------------------------------------
async function chargerMesReservations() {
  state.mesResa = state.patient ? await DB.reservationsPatient(state.patient.id) : [];
  const actives = state.mesResa.filter((r) => r.statut === "attente" || r.statut === "prete").length;
  $("#my-resa-count").textContent = actives || "";
}

function openReservation(p) {
  const med = state.med;
  openModal(`
    <h2 class="modal-title">Réserver votre médicament</h2>
    <p class="modal-sub">La pharmacie le met de côté pendant 2 h. Vous recevez un QR code à montrer au comptoir.</p>
    <div class="recap">
      <strong>${esc(med.name)}</strong>
      <span class="muted">${esc(med.molecule)} · ${esc(med.form)}</span>
      <span>${ic("hospital", 14)} ${esc(p.name)} · ${esc(p.quartier)}, ${esc(p.ville)}${p.dist != null ? ` · ${fmtKm(p.dist)}` : ""}</span>
      ${p.status === "limite" ? `<span class="badge warn" style="align-self:flex-start">Stock limité</span>` : ""}
    </div>
    <form class="form" id="resa-form" novalidate>
      <div class="field" data-f="nom">
        <label for="f-nom">Nom complet *</label>
        <input id="f-nom" name="nom" autocomplete="name" placeholder="Ex : Fatima Alaoui" value="${esc(state.patient?.nom || "")}" />
        <div class="err">Entrez votre nom (au moins 3 lettres).</div>
      </div>
      <div class="field" data-f="tel">
        <label for="f-tel">Téléphone *</label>
        <input id="f-tel" name="tel" type="tel" autocomplete="tel" inputmode="tel" placeholder="0550 12 34 56" value="${esc(state.patient?.tel ? telLocal(state.patient.tel) : "")}" />
        <div class="err">Numéro algérien invalide (ex : 0550 12 34 56).</div>
      </div>
      <div class="row2">
        <div class="field">
          <label for="f-qte">Quantité</label>
          <select id="f-qte" name="qte">${[1, 2, 3].map((n) => `<option value="${n}">${n} boîte${n > 1 ? "s" : ""}</option>`).join("")}</select>
        </div>
        <div class="field">
          <label for="f-heure">Passage prévu</label>
          <select id="f-heure" name="heure">
            <option value="30 min">Dans 30 min</option>
            <option value="1 h" selected>Dans 1 h</option>
            <option value="2 h">Dans 2 h</option>
          </select>
        </div>
      </div>
      <label class="check"><input type="checkbox" name="ordonnance" id="f-ord" /> <span>J'ai une ordonnance (à présenter en pharmacie)</span></label>
      <div class="field">
        <label for="f-note">Note pour le pharmacien (optionnel)</label>
        <textarea id="f-note" name="note" rows="2" maxlength="200" placeholder="Ex : pour un enfant de 6 ans"></textarea>
      </div>
      <div class="modal-actions">
        <button type="submit" class="btn" id="resa-submit">Confirmer la réservation</button>
        <button type="button" class="btn ghost" id="resa-cancel">Annuler</button>
      </div>
    </form>`);
  $("#resa-cancel").onclick = closeModal;
  $("#f-nom").focus();
  ["#f-nom", "#f-tel"].forEach((s) =>
    $(s).addEventListener("input", (e) => e.target.closest(".field").classList.remove("invalid"))
  );

  $("#resa-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const nom = f.nom.value.trim();
    const tel = telNettoye(f.tel.value);
    const okNom = nom.replace(/[^a-zA-ZÀ-ÿ؀-ۿ]/g, "").length >= 3;
    const okTel = TEL_DZ.test(tel);
    document.querySelector('[data-f="nom"]').classList.toggle("invalid", !okNom);
    document.querySelector('[data-f="tel"]').classList.toggle("invalid", !okTel);
    if (!okNom || !okTel) return;

    $("#resa-submit").disabled = true;
    $("#resa-submit").textContent = "Envoi…";
    try {
      const resa = await DB.creerReservation({
        pharmacieId: p.id,
        medicamentId: med.id,
        patientId: state.patient.id,
        nom,
        tel,
        quantite: +f.qte.value,
        passage: f.heure.value,
        ordonnance: f.ordonnance.checked,
        note: f.note.value.trim(),
      });
      await chargerMesReservations();
      showReservationQR(resa, { nouvelle: true });
    } catch (err) {
      $("#resa-submit").disabled = false;
      $("#resa-submit").textContent = "Confirmer la réservation";
      toast("La réservation n'a pas pu être envoyée. Réessayez. " + esc(err.message || ""), 5000);
    }
  });
}

function showReservationQR(resa, { nouvelle = false } = {}) {
  const p = PHARMACIES.find((x) => x.id === resa.pharmacieId) || { name: "Pharmacie", address: "", lat: 0, lng: 0 };
  const med = MEDICINES.find((m) => m.id === resa.medicamentId) || { name: resa.medicamentId };
  const st = RESA_STATUTS[resa.statut] || RESA_STATUTS.attente;
  const fini = resa.statut === "retiree" || resa.statut === "annulee";
  openModal(
    `
    <h2 class="modal-title">${nouvelle ? `${ic("check-circle", 22, "title-ic")} Réservation confirmée` : "Ma réservation"}</h2>
    <p class="modal-sub">${fini ? "Cette réservation est terminée." : `Montrez ce QR code au comptoir${resa.ordonnance ? " avec votre ordonnance" : ""}. Le pharmacien le scanne pour vous remettre le médicament.`}</p>
    <div class="qr-box ${fini ? "done" : ""}">
      ${qrSvg(qrContenu(resa))}
      <div class="qr-code-txt">${esc(resa.code)}</div>
      <span class="badge ${st.cls}">${st.label}</span>
    </div>
    <div class="recap">
      <strong>${resa.quantite} × ${esc(med.name)}</strong>
      <span>${ic("hospital", 14)} ${esc(p.name)}, ${esc(p.address)}${p.ville ? `, ${esc(p.ville)}` : ""}</span>
      <span>${ic("clock", 14)} Réservé à ${heure(resa.date)} · passage prévu dans ${esc(resa.passage)} · gardé 2 h</span>
      <span>${ic("user", 14)} ${esc(resa.nom)} · ${esc(resa.tel)}</span>
    </div>
    ${resa.statut === "retiree" ? blocNoter(resa) : ""}
    <div class="modal-actions">
      ${fini ? "" : `<a class="btn" target="_blank" rel="noopener" href="${itineraire(p)}">${ic("navigation", 16)} Y aller maintenant</a>`}
      <button class="btn ghost" id="resa-close">Fermer</button>
    </div>
    <p class="note">Gardez cette page : vous retrouvez le QR code à tout moment dans « Mes réservations ».</p>`,
    { onClose: nouvelle ? () => selectPharmacy(p.id, { fly: false }) : null }
  );
  $("#resa-close").onclick = closeModal;
  brancherNoter(resa, p);
}

// ---------------------------------------------------------------------
//  Avis : noter la pharmacie après le retrait
// ---------------------------------------------------------------------
const dejaNote = (resa) => Object.values(state.avis).flat().some((a) => a.reservationId === resa.id);
function blocNoter(resa) {
  if (dejaNote(resa)) return `<p class="note">${ic("check", 13)} Merci, vous avez noté cette pharmacie.</p>`;
  return `<form class="rate-box" id="rate-form">
      <strong>Comment s'est passé le retrait ?</strong>
      <div class="rate-stars" role="radiogroup" aria-label="Note sur 5">
        ${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="rate-star" data-n="${n}" aria-label="${n} étoile${n > 1 ? "s" : ""}">${ic("star", 28)}</button>`).join("")}
      </div>
      <textarea name="commentaire" rows="2" maxlength="300" placeholder="Un mot pour les autres patients (optionnel)"></textarea>
      <button class="btn" type="submit" disabled>Envoyer mon avis</button>
    </form>`;
}
function brancherNoter(resa, p) {
  const f = $("#rate-form");
  if (!f) return;
  let note = 0;
  const stars = f.querySelectorAll(".rate-star");
  stars.forEach((b) =>
    b.addEventListener("click", () => {
      note = +b.dataset.n;
      stars.forEach((x) => x.classList.toggle("on", +x.dataset.n <= note));
      f.querySelector("[type=submit]").disabled = false;
    })
  );
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!note) return;
    try {
      await DB.ajouterAvis({
        pharmacieId: p.id,
        reservationId: resa.id,
        note,
        commentaire: f.commentaire.value.trim(),
        auteur: (state.patient?.nom || "Patient").split(" ")[0],
      });
      await chargerAvis();
      f.outerHTML = `<p class="note">${ic("check", 13)} Merci pour votre avis !</p>`;
      render();
    } catch (err) {
      toast(esc(err.message || "Avis non envoyé."));
    }
  });
}

function openAvis(p) {
  const liste = [...(state.avis[p.id] || [])].sort((a, b) => new Date(b.date) - new Date(a.date));
  const r = resumeAvis(liste);
  openModal(`
    <h2 class="modal-title">Avis · ${esc(p.name)}</h2>
    <p class="modal-sub">${etoiles(r.moyenne || 0)} <strong>${r.nombre ? fmtNote(r.moyenne) : "–"}</strong> sur ${r.nombre} avis de patients ayant retiré une réservation.</p>
    <ul class="avis-list">${liste
      .slice(0, 30)
      .map((a) => `<li><div class="avis-top"><strong>${esc(a.auteur || "Patient")}</strong>${etoiles(a.note, 12)}<span class="small muted">${new Date(a.date).toLocaleDateString("fr-FR")}</span></div>${a.commentaire ? `<div>${esc(a.commentaire)}</div>` : ""}</li>`)
      .join("")}</ul>
    <div class="modal-actions"><button class="btn ghost" id="avis-close">Fermer</button></div>`);
  $("#avis-close").onclick = closeModal;
}

async function openMesReservations() {
  await chargerMesReservations();
  const list = [...state.mesResa].sort((a, b) => new Date(b.date) - new Date(a.date));
  openModal(`
    <h2 class="modal-title">Mes réservations</h2>
    <p class="modal-sub">Les réservations de votre compte (${esc(state.patient?.email || "")}).</p>
    ${
      list.length
        ? `<ul class="my-resa">${list
            .map((r) => {
              const p = PHARMACIES.find((x) => x.id === r.pharmacieId);
              const med = MEDICINES.find((m) => m.id === r.medicamentId);
              const st = RESA_STATUTS[r.statut] || RESA_STATUTS.attente;
              return `<li data-id="${esc(r.id)}">
                <div><strong>${r.quantite} × ${esc(med?.name || r.medicamentId)}</strong>
                <div class="small muted">${esc(p?.name || "")} · ${esc(r.code)} · ${heure(r.date)}</div></div>
                <span class="badge ${st.cls}">${st.label}</span>
              </li>`;
            })
            .join("")}</ul>`
        : `<div class="empty">Aucune réservation pour l'instant.<br><span class="small">Cherchez un médicament puis choisissez « Réserver ».</span></div>`
    }
    <div class="modal-actions"><button class="btn ghost" id="my-close">Fermer</button></div>`);
  $("#my-close").onclick = closeModal;
  document.querySelectorAll(".my-resa li").forEach((li) =>
    li.addEventListener("click", () => showReservationQR(state.mesResa.find((r) => r.id === li.dataset.id)))
  );
}
$("#my-resa").addEventListener("click", openMesReservations);

// ---------------------------------------------------------------------
//  Recherche + autocomplétion
// ---------------------------------------------------------------------
const input = $("#search");
const sug = $("#suggestions");
let sugIndex = 0, sugItems = [];

function searchMeds(q) {
  const n = norm(q.trim());
  if (!n) return [];
  return MEDICINES.filter((m) => norm(m.name).includes(n) || norm(m.molecule).includes(n))
    .sort((a, b) => norm(a.name).indexOf(n) - norm(b.name).indexOf(n))
    .slice(0, 8);
}

function renderSuggestions() {
  sugItems = searchMeds(input.value);
  sugIndex = 0;
  if (!sugItems.length) {
    sug.innerHTML = input.value.trim() ? `<li class="muted">Aucun médicament trouvé</li>` : "";
    sug.classList.toggle("hidden", !input.value.trim());
    return;
  }
  sug.innerHTML = sugItems
    .map(
      (m, i) => `
      <li data-i="${i}" class="${i === 0 ? "active" : ""}">
        <div><div class="sug-name">${esc(m.name)}</div><div class="sug-mol">${esc(m.molecule)} · ${esc(m.form)}</div></div>
        ${m.generique ? '<span class="tag">Générique</span>' : ""}
      </li>`
    )
    .join("");
  sug.classList.remove("hidden");
  sug.querySelectorAll("li[data-i]").forEach((li) =>
    li.addEventListener("mousedown", (e) => {
      e.preventDefault();
      selectMed(sugItems[+li.dataset.i]);
    })
  );
}

function selectMed(med, { fit = true } = {}) {
  state.med = med;
  input.value = med ? med.name : "";
  $("#clear").classList.toggle("hidden", !med);
  sug.classList.add("hidden");
  input.blur();
  state.selected = null;
  $("#detail").classList.add("hidden");
  render();
  if (fit) fitToResults();
  if (med) DB.enregistrerRecherche({ medicamentId: med.id, lat: state.user?.[0] ?? null, lng: state.user?.[1] ?? null }).catch(() => {});
}

input.addEventListener("input", () => {
  $("#clear").classList.toggle("hidden", !input.value);
  renderSuggestions();
});
input.addEventListener("focus", () => input.value && renderSuggestions());
input.addEventListener("blur", () => setTimeout(() => sug.classList.add("hidden"), 120));
input.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!sugItems.length) return;
    sugIndex = (sugIndex + (e.key === "ArrowDown" ? 1 : -1) + sugItems.length) % sugItems.length;
    sug.querySelectorAll("li").forEach((li, i) => li.classList.toggle("active", i === sugIndex));
  } else if (e.key === "Enter" && sugItems.length) {
    selectMed(sugItems[sugIndex]);
  } else if (e.key === "Escape") {
    sug.classList.add("hidden");
  }
});
$("#clear").addEventListener("click", () => {
  selectMed(null, { fit: false });
  fitToResults();
  input.focus();
});

function renderChips() {
  const QUICK = ["doliprane-1000", "augmentin-1g", "ventoline", "lantus"];
  const meds = QUICK.map((id) => MEDICINES.find((x) => x.id === id)).filter(Boolean);
  $("#quick-chips").innerHTML = meds.map((m) => `<button class="chip" data-id="${esc(m.id)}">${esc(m.name.split(" (")[0])}</button>`).join("");
  $("#quick-chips").querySelectorAll(".chip").forEach((c) =>
    c.addEventListener("click", () => selectMed(MEDICINES.find((m) => m.id === c.dataset.id)))
  );
}

// ---------------------------------------------------------------------
//  Photo du médicament → agent IA (agent.js) → recherche des pharmacies
// ---------------------------------------------------------------------
function lirePhoto(file, max = 1280) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL("image/jpeg", 0.85);
      resolve({ dataUrl, base64: dataUrl.split(",")[1], mediaType: "image/jpeg", file });
    };
    img.onerror = () => reject(new Error("Image illisible"));
    img.src = url;
  });
}

function stepHtml(kind, text) {
  const dot = { ok: `<span class="dot">${ic("check", 13)}</span>`, spin: '<span class="dot spin"></span>', bad: '<span class="dot bad">!</span>', wait: '<span class="dot wait">·</span>' }[kind];
  return `<li>${dot}<span>${text}</span></li>`;
}

async function openAgent(file) {
  let photo;
  try {
    photo = await lirePhoto(file);
  } catch {
    return toast("Impossible de lire cette image. Essayez une autre photo.");
  }

  openModal(`
    <h2 class="modal-title">${ic("sparkles", 20, "title-ic")} Agent Saydaliti</h2>
    <p class="modal-sub">Je lis la photo, je retrouve le médicament et je cherche les pharmacies ${state.user ? `à moins de ${state.radius} km` : "qui l'ont"}.</p>
    <img class="photo-preview" src="${photo.dataUrl}" alt="Photo envoyée" />
    <ul class="steps" id="agent-steps">${stepHtml("spin", "Lecture de la photo…")}</ul>
    <div id="agent-zone"></div>`);
  const steps = $("#agent-steps");
  const zone = $("#agent-zone");
  const setLast = (kind, text) => {
    steps.lastElementChild.outerHTML = stepHtml(kind, text);
  };

  // 1) Appel à VOTRE agent IA (agent.js)
  let reponse = null;
  if (typeof AGENT_BRANCHE !== "undefined" && AGENT_BRANCHE) {
    try {
      reponse = await identifierMedicament(photo);
    } catch (err) {
      setLast("bad", `L'agent IA n'a pas répondu (${esc(err.message)}).`);
    }
  } else {
    await sleep(400);
    setLast("bad", "Agent IA pas encore branché (voir agent.js).");
  }

  if (reponse) {
    const med = reponse.medicament_id ? MEDICINES.find((m) => m.id === reponse.medicament_id) : trouverDansCatalogue(reponse.nom || "", reponse.molecule || "");
    setLast("ok", `Photo lue : « ${esc(reponse.nom || med?.name || "?")} »${reponse.confiance ? ` · confiance ${esc(reponse.confiance)}` : ""}`);
    return poursuivreAgent(med, reponse.nom, steps, zone);
  }

  // 2) Sans agent : l'utilisateur tape le nom lu sur la boîte
  zone.innerHTML = `
    <form class="form" id="agent-manual">
      <div class="field">
        <label for="f-lu">Quel nom est écrit sur la boîte ?</label>
        <input id="f-lu" placeholder="Ex : Augmentin 1g" autocomplete="off" />
      </div>
      <button class="btn" type="submit">Continuer la recherche</button>
    </form>`;
  $("#f-lu").focus();
  $("#agent-manual").onsubmit = (e) => {
    e.preventDefault();
    const txt = $("#f-lu").value.trim();
    if (!txt) return;
    steps.insertAdjacentHTML("beforeend", stepHtml("ok", `Nom saisi : « ${esc(txt)} »`));
    zone.innerHTML = "";
    poursuivreAgent(trouverDansCatalogue(txt), txt, steps, zone);
  };
}

async function poursuivreAgent(med, nomLu, steps, zone) {
  steps.insertAdjacentHTML("beforeend", stepHtml("spin", "Recherche dans le catalogue…"));
  await sleep(450);
  if (!med) {
    steps.lastElementChild.outerHTML = stepHtml("bad", "Médicament introuvable dans le catalogue");
    zone.innerHTML = `
      <div class="result-card ko">
        <div class="result-name">Je n'ai pas reconnu ce médicament</div>
        <p class="small" style="margin:6px 0 0">${nomLu ? `« ${esc(nomLu)} » n'est pas dans notre catalogue. ` : ""}Essayez une photo plus nette, ou tapez son nom dans la recherche.</p>
      </div>
      <div class="modal-actions">
        <button class="btn" id="agent-retry">${ic("camera", 16)} Reprendre une photo</button>
        <button class="btn ghost" id="agent-close">Fermer</button>
      </div>`;
    $("#agent-retry").onclick = () => $("#photo-input").click();
    $("#agent-close").onclick = closeModal;
    return;
  }
  steps.lastElementChild.outerHTML = stepHtml("ok", `Identifié : <strong>${esc(med.name)}</strong> (${esc(med.molecule)})`);

  steps.insertAdjacentHTML("beforeend", stepHtml("spin", `Recherche des pharmacies ${state.gardeOnly ? "de garde " : ""}${state.user ? `à moins de ${state.radius} km` : ""}…`));
  await sleep(550);
  const dispo = pharmaciesWithInfo({ med }).filter((p) => p.status !== "rupture");
  let cible = med, pharmacie = dispo[0], equivalent = null;
  if (!pharmacie) {
    steps.lastElementChild.outerHTML = stepHtml("bad", "En rupture dans toutes les pharmacies");
    steps.insertAdjacentHTML("beforeend", stepHtml("spin", "Recherche d'un équivalent (même molécule)…"));
    await sleep(500);
    equivalent = equivalentsFor(med)[0] || null;
    if (equivalent) {
      cible = equivalent.m;
      pharmacie = equivalent.nearest;
      steps.lastElementChild.outerHTML = stepHtml("ok", `Équivalent trouvé : <strong>${esc(cible.name)}</strong>`);
    } else {
      steps.lastElementChild.outerHTML = stepHtml("bad", "Aucun équivalent disponible");
    }
  } else {
    steps.lastElementChild.outerHTML = stepHtml("ok", `${dispo.length} pharmacie${dispo.length > 1 ? "s ont" : " a"} ce médicament`);
  }

  zone.innerHTML = pharmacie
    ? `
      <div class="result-card">
        <div class="small muted">${equivalent ? "Équivalent conseillé" : state.user ? "Pharmacie la plus proche" : "Pharmacie qui l'a"}</div>
        <div class="result-name">${esc(pharmacie.name)}</div>
        <div class="small">${esc(cible.name)} · ${STATUS[pharmacie.status].label} · ${
          pharmacie.dist != null ? `${fmtKm(pharmacie.dist)} (≈ ${carMin(pharmacie.dist)} min)` : esc(pharmacie.ville)
        }</div>
        ${equivalent ? `<p class="note">Demandez l'avis du pharmacien avant de remplacer ${esc(med.name)} par un équivalent.</p>` : ""}
      </div>
      <div class="modal-actions">
        <button class="btn" id="agent-go">Voir sur la carte et réserver</button>
        <button class="btn ghost" id="agent-close">Fermer</button>
      </div>`
    : `
      <div class="result-card ko">
        <div class="result-name">Aucune pharmacie n'en a pour l'instant</div>
        <p class="small" style="margin:6px 0 0">Essayez d'élargir le rayon ou d'afficher toutes les pharmacies (pas seulement de garde).</p>
      </div>
      <div class="modal-actions">
        <button class="btn" id="agent-go">Voir les résultats</button>
        <button class="btn ghost" id="agent-close">Fermer</button>
      </div>`;
  $("#agent-close").onclick = closeModal;
  $("#agent-go").onclick = () => {
    closeModal();
    selectMed(cible, { fit: !pharmacie });
    if (pharmacie) selectPharmacy(pharmacie.id);
  };
}

$("#photo-btn").addEventListener("click", () => $("#photo-input").click());
$("#ai-btn").addEventListener("click", () => $("#photo-input").click());
$("#photo-input").addEventListener("change", (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (file) openAgent(file);
});

// ---------------------------------------------------------------------
//  Filtres
// ---------------------------------------------------------------------
function setFilter(f) {
  state.gardeOnly = f === "garde";
  document.querySelectorAll(".seg").forEach((b) => b.classList.toggle("active", b.dataset.filter === f));
  render();
  fitToResults();
}
document.querySelectorAll(".seg").forEach((b) => b.addEventListener("click", () => setFilter(b.dataset.filter)));

// ---------------------------------------------------------------------
//  Temps réel : stock, gardes, réservations mis à jour par les pharmacies
// ---------------------------------------------------------------------
DB.ecouter(async (type) => {
  const avant = new Map(state.mesResa.map((r) => [r.id, r.statut]));
  await chargerDonnees();
  await chargerAvis();
  await chargerMesReservations();
  if (state.med) state.med = MEDICINES.find((m) => m.id === state.med.id) || state.med;
  render();
  if (state.selected && !$("#detail").classList.contains("hidden")) selectPharmacy(state.selected, { fly: false });
  if (type === "stocks") toast(ic("refresh", 15) + " Une pharmacie vient de mettre à jour son stock.");
  if (type === "reservations") {
    const changee = state.mesResa.find((r) => avant.has(r.id) && avant.get(r.id) !== r.statut);
    if (changee?.statut === "prete") toast(`${ic("package-check", 15)} Votre réservation <strong>${esc(changee.code)}</strong> est prête à retirer.`, 6000);
    if (changee?.statut === "retiree") toast(`${ic("package", 15)} Réservation <strong>${esc(changee.code)}</strong> remise. Bon rétablissement !`, 6000);
    if (changee?.statut === "annulee") toast(`La pharmacie a annulé la réservation <strong>${esc(changee.code)}</strong>.`, 6000);
  }
});

// ---------------------------------------------------------------------
//  Démarrage
// ---------------------------------------------------------------------
(async () => {
  state.patient = await DB.patientConnecte();
  if (!state.patient) return location.replace("/compte?suite=/app");
  $("#user-name").textContent = state.patient.nom.split(" ")[0];
  $("#logout").onclick = async () => {
    await DB.deconnexionPatient();
    location.href = "/";
  };
  document.querySelectorAll(".seg").forEach((b) => b.classList.toggle("active", b.dataset.filter === (state.gardeOnly ? "garde" : "all")));
  try {
    await chargerDonnees();
    await chargerAvis();
    await chargerMesReservations();
  } catch (err) {
    toast("Impossible de charger les données. Vérifiez la connexion. " + esc(err.message || ""), 8000);
  }
  renderChips();
  render();
  fitToResults();

  // Localisation : directe si déjà autorisée, sinon on explique d'abord
  try {
    const perm = await navigator.permissions?.query({ name: "geolocation" });
    if (perm?.state === "granted") return requestLocation({ silent: true });
  } catch {}
  openLocationModal();
})();
