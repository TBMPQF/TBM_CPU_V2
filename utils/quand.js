"use strict";
// Date d'une session, saisie en heure de Paris : « ce soir 21h », « demain 20h30 », « 12/12 21:00 » ou « 12/12/2026 21h30 ».
// Les conversions passent par le fuseau de Paris (heure d'été comme d'hiver), sans bibliothèque de dates.
const FORMAT_PARIS = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Paris",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const DELAI_MAX_MS = 60 * 24 * 60 * 60 * 1000; // une session se fixe 60 jours à l'avance au plus
// « ce soir 21h », « demain 20:30 », « 21h » : l'heure seule se lit aujourd'hui.
const FORME_HEURE = /^(?:(ce soir|demain)\s+)?(\d{1,2})(?:\s*[h:]\s*(\d{2})?)?$/;
// « 12/12 21:00 » ou « 12/12/2026 21h30 ».
const FORME_DATE = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\s+(\d{1,2})(?:\s*[h:]\s*(\d{2})?)?$/;

// Composantes d'un instant, lues à Paris.
function partiesParis(instant) {
  const parties = Object.fromEntries(
    FORMAT_PARIS.formatToParts(new Date(instant)).map((partie) => [partie.type, Number(partie.value)])
  );
  return {
    annee: parties.year,
    mois: parties.month,
    jour: parties.day,
    heure: parties.hour,
    minute: parties.minute,
    seconde: parties.second,
  };
}

// Écart, en millisecondes, entre l'heure de Paris et UTC à cet instant.
function decalageParis(instant) {
  const p = partiesParis(instant);
  return Date.UTC(p.annee, p.mois - 1, p.jour, p.heure, p.minute, p.seconde) - Math.floor(instant / 1000) * 1000;
}

// Instant UTC d'une heure de Paris. Deux passages suffisent, y compris autour d'un changement d'heure.
function instantParis(annee, mois, jour, heure, minute) {
  const naif = Date.UTC(annee, mois - 1, jour, heure, minute);
  const premier = naif - decalageParis(naif);
  return naif - decalageParis(premier);
}

function jourParis(maintenant) {
  const { annee, mois, jour } = partiesParis(maintenant);
  return { annee, mois, jour };
}

function ajouterJours({ annee, mois, jour }, nombre) {
  const date = new Date(Date.UTC(annee, mois - 1, jour + nombre));
  return { annee: date.getUTCFullYear(), mois: date.getUTCMonth() + 1, jour: date.getUTCDate() };
}

// Vrai si ce jour existe dans ce mois : le 31 février n'existe pas, le 29 février dépend de l'année.
function dateExiste({ annee, mois, jour }) {
  const date = new Date(Date.UTC(annee, mois - 1, jour));
  return date.getUTCFullYear() === annee && date.getUTCMonth() === mois - 1 && date.getUTCDate() === jour;
}

// Lit la date saisie. Renvoie { debut } (un Date), ou { erreur } expliquant ce qui ne va pas.
function lireQuand(texte, maintenant = Date.now()) {
  const saisie = String(texte ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const aujourdhui = jourParis(maintenant);
  let date;
  let heure;
  let minute;

  const correspondanceHeure = FORME_HEURE.exec(saisie);
  const correspondanceDate = correspondanceHeure ? null : FORME_DATE.exec(saisie);
  if (correspondanceHeure) {
    const [, relatif, h, m] = correspondanceHeure;
    date = relatif === "demain" ? ajouterJours(aujourdhui, 1) : aujourdhui;
    heure = Number(h);
    minute = Number(m ?? 0);
  } else if (correspondanceDate) {
    const [, jour, mois, annee, h, m] = correspondanceDate;
    date = { annee: annee ? Number(annee) : aujourdhui.annee, mois: Number(mois), jour: Number(jour) };
    if (!dateExiste(date)) return { erreur: "Cette date n'existe pas." };
    heure = Number(h);
    minute = Number(m ?? 0);
  } else {
    return { erreur: "Je n'ai pas compris la date : écris par exemple « ce soir 21h », « demain 20h30 » ou « 12/12 21:00 »." };
  }
  if (heure > 23 || minute > 59) return { erreur: "Cette heure n'existe pas." };

  const debut = instantParis(date.annee, date.mois, date.jour, heure, minute);
  if (debut <= maintenant) return { erreur: "Cette date est déjà passée." };
  if (debut - maintenant > DELAI_MAX_MS) return { erreur: "Une session se fixe 60 jours à l'avance au plus." };
  return { debut: new Date(debut) };
}

module.exports = { lireQuand };
