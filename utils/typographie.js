// Typographie du bot : la première lettre de chaque phrase est en gras Unicode, comme « 𝐌erci » ou « 𝐓u ».

const MAJUSCULE_GRASSE_A = 0x1d400; // 𝐀
const MINUSCULE_GRASSE_A = 0x1d41a; // 𝐚

function grasse(lettre) {
  const code = lettre.codePointAt(0);
  if (code >= 0x41 && code <= 0x5a) return String.fromCodePoint(MAJUSCULE_GRASSE_A + code - 0x41);
  if (code >= 0x61 && code <= 0x7a) return String.fromCodePoint(MINUSCULE_GRASSE_A + code - 0x61);
  return lettre;
}

// Débuts de phrase : début du texte, après une ponctuation finale, après « 丨 » ou « ◟ », après un saut de ligne.
const DEBUT_DE_PHRASE = /(^|[.!?…]\s+|[丨◟]\s*|\n\s*)([A-Za-z])/g;

function enGras(texte) {
  return texte.replace(DEBUT_DE_PHRASE, (_, avant, lettre) => avant + grasse(lettre));
}

module.exports = { enGras, grasse };
