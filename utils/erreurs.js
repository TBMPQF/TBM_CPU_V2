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

module.exports = { installerCapteurErreurs, enregistrerErreur, viderErreurs, formaterRapport, masquerSecrets };
