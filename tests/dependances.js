"use strict";
// Vérifie que chaque paquet requis par le code est déclaré dans package.json : sinon le bot peut
// échouer au démarrage dans l'image Docker, qui n'installe que les dépendances déclarées (npm ci --omit=dev).
// Un paquet utilisé seulement par tests/ peut être une devDependency : il n'est pas dans l'image.
// Les paquets déclarés mais jamais requis directement ne font qu'être signalés : DisTube et ses
// dépendances les chargent eux-mêmes.
// Lancement : node tests/dependances.js (depuis la racine du dépôt, ou avec le chemin de la racine).
const fs = require("fs");
const path = require("path");
const { builtinModules } = require("module");

const racine = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const pkg = JSON.parse(fs.readFileSync(path.join(racine, "package.json"), "utf8"));
const declares = new Set(Object.keys(pkg.dependencies || {}));
const declaresDev = new Set(Object.keys(pkg.devDependencies || {}));
const builtins = new Set(builtinModules.map((m) => m.replace(/^node:/, "")));

function fichiersJs(dir) {
  const sorties = [];
  for (const entree of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entree.name.startsWith(".") || entree.name === "node_modules") continue;
    const chemin = path.join(dir, entree.name);
    if (entree.isDirectory()) sorties.push(...fichiersJs(chemin));
    else if (entree.name.endsWith(".js")) sorties.push(chemin);
  }
  return sorties;
}

const requis = new Map(); // paquet -> fichiers qui le requièrent
for (const fichier of fichiersJs(racine)) {
  const texte = fs.readFileSync(fichier, "utf8");
  for (const m of texte.matchAll(/require(?:\.resolve)?\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const cible = m[1];
    if (cible.startsWith(".") || cible.startsWith("/")) continue;
    const paquet = cible.startsWith("@") ? cible.split("/").slice(0, 2).join("/") : cible.split("/")[0];
    if (builtins.has(paquet)) continue;
    if (!requis.has(paquet)) requis.set(paquet, new Set());
    requis.get(paquet).add(path.relative(racine, fichier));
  }
}

const seulementDansTests = (paquet) => [...requis.get(paquet)].every((f) => f.startsWith(`tests${path.sep}`));
const manquants = [...requis.keys()].filter(
  (p) => !declares.has(p) && !(declaresDev.has(p) && seulementDansTests(p))
);
const inutilises = [...declares, ...declaresDev].filter((p) => !requis.has(p));
console.log("Requis mais non déclarés :", manquants.length ? manquants.join(", ") : "aucun");
for (const paquet of manquants) console.log(`  ${paquet} : ${[...requis.get(paquet)].join(", ")}`);
console.log("Déclarés mais jamais requis directement :", inutilises.length ? inutilises.join(", ") : "aucun");
if (manquants.length) process.exitCode = 1;
