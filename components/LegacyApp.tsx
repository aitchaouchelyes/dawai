"use client";

// Monte un écran « classique » (app patient ou espace pharmacien) :
// 1) affiche sa structure HTML, 2) expose la couche de données (lib/db.js) sur window,
// 3) charge les scripts dans l'ordre (bibliothèques CDN puis public/legacy/*.js).
import { useEffect } from "react";
import { DB } from "@/lib/db";
import { seeded } from "@/lib/seed";
import { iconesSvg } from "./icones";

const LIBS: Record<string, string[]> = {
  app: [
    "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
    "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js",
    "/legacy/commun.js",
    "/legacy/agent.js",
    "/legacy/app.js",
  ],
  pharmacien: [
    "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
    "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js",
    "/legacy/commun.js",
    "/legacy/pharmacien.js",
  ],
};

function charger(src: string) {
  return new Promise<void>((ok, ko) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = false;
    s.onload = () => ok();
    s.onerror = () => ko(new Error("Script introuvable : " + src));
    document.body.appendChild(s);
  });
}

export default function LegacyApp({ html, ecran, bodyClass }: { html: string; ecran: "app" | "pharmacien"; bodyClass?: string }) {
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    // Les scripts classiques déclarent des constantes globales : ne les charger qu'une fois par page
    if (w.__saydalitiEcran) return;
    w.__saydalitiEcran = ecran;
    const LUCIDE = iconesSvg();
    Object.assign(w, { DB, seeded, LUCIDE });
    // Remplace les <i data-lucide="nom" data-size="16"> de la structure HTML par les icônes Lucide
    document.querySelectorAll<HTMLElement>("i[data-lucide]").forEach((el) => {
      const svg = LUCIDE[el.dataset.lucide || ""];
      if (!svg) return;
      const t = document.createElement("template");
      const taille = el.dataset.size || "16";
      t.innerHTML = svg.replace(/width="24" height="24"/, `width="${taille}" height="${taille}"`);
      const node = t.content.firstElementChild as SVGElement;
      if (el.dataset.class) node.classList.add(...el.dataset.class.split(" "));
      el.replaceWith(node);
    });
    if (bodyClass) document.body.classList.add(bodyClass);
    (async () => {
      for (const src of LIBS[ecran]) await charger(src);
    })().catch((e) => console.error(e));
  }, [ecran, bodyClass]);

  return <div className="contents" dangerouslySetInnerHTML={{ __html: html }} />;
}
