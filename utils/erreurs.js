// Capture des erreurs écrites dans la console, pour le rapport envoyé toutes les 5 heures.
const MAX_ENTREES = 200;
const MAX_CARACTERES_PAR_ENTREE = 600;

let tampon = [];
let installe = false;

// Masque ce qui ressemble à un secret avant d'envoyer le texte sur Discord.
function masquerSecrets(texte) {
  return texte
    .replace(/mongodb(\+srv)?:\/\/[^\s'"`]+/gi, "mongodb://[masqué]")
    .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g, "[jeton masqué]");
}

function texteDe(valeur) {
  if (valeur instanceof Error) return valeur.stack || `${valeur.name}: ${valeur.message}`;
  if (typeof valeur === "string") return valeur;
  try {
    return JSON.stringify(valeur) ?? String(valeur);
  } catch {
    return String(valeur);
  }
}

function enregistrerErreur(args) {
  const texte = masquerSecrets(args.map(texteDe).join(" "))
    .replace(/`/g, "'")
    .slice(0, MAX_CARACTERES_PAR_ENTREE);
  tampon.push({ date: Date.now(), texte });
  if (tampon.length > MAX_ENTREES) tampon.shift();
}

// Garde le comportement de console.error (affichage et fichiers de logs inchangés) et mémorise le message.
function installerCapteurErreurs() {
  if (installe) return;
  installe = true;

  const original = console.error.bind(console);
  console.error = (...args) => {
    try {
      enregistrerErreur(args);
    } catch {
      // Une erreur de capture ne doit jamais empêcher l'affichage
    }
    original(...args);
  };
}

// Lecture sans vider le tampon (pour /sante) : renvoie l'entrée la plus récente, ou null.
function lireDerniereErreur() {
  return tampon.length ? tampon[tampon.length - 1] : null;
}

function viderErreurs() {
  const entrees = tampon;
  tampon = [];
  return entrees;
}

function formaterRapport(entrees, limite = 3500) {
  if (entrees.length === 0) return "✅ Aucune erreur depuis le dernier rapport.";

  let texte = "";
  let affichees = 0;
  for (const entree of entrees) {
    const ligne = `[${new Date(entree.date).toISOString()}] ${entree.texte}\n`;
    if (texte.length + ligne.length > limite) break;
    texte += ligne;
    affichees++;
  }

  const reste = entrees.length - affichees;
  return "```\n" + texte + "```" + (reste > 0 ? `\n… et ${reste} autre(s) erreur(s) non affichée(s).` : "");
}

// Erreurs Discord attendues : le message, le salon, l'interaction ou le membre n'existe plus (supprimé ou quitté
// entre-temps). Elles ne méritent pas de trace.
const CODES_DISCORD_BENINS = new Set([10003, 10007, 10008, 10062]);

// Pour `.catch(...)` : journalise l'erreur avec son contexte, sauf les erreurs Discord attendues.
// Elle part dans la console, donc dans le rapport d'erreurs, sans message immédiat dans le salon ERROR.
function journaliserErreur(contexte) {
  return (erreur) => {
    if (CODES_DISCORD_BENINS.has(erreur?.code)) return;
    console.error(`[${contexte}]`, erreur?.stack ?? erreur);
  };
}

module.exports = {
  installerCapteurErreurs,
  enregistrerErreur,
  viderErreurs,
  lireDerniereErreur,
  formaterRapport,
  masquerSecrets,
  journaliserErreur,
  CODES_DISCORD_BENINS,
};
