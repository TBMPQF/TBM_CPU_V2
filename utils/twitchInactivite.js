"use strict";
// Délai sans live avant de retirer le rôle streamer. Réglé par serveur dans /setconfig → Twitch.
// Valeur 0 : jamais. Sans réglage enregistré, le délai est de 7 jours.
const { ActionRowBuilder, StringSelectMenuBuilder } = require("discord.js");

const JOUR_MS = 24 * 60 * 60 * 1000;
const DELAI_PAR_DEFAUT_JOURS = 7;
const DELAIS_INACTIVITE = [
  { jours: 0, libelle: "Jamais" },
  { jours: 1, libelle: "1 jour" },
  { jours: 3, libelle: "3 jours" },
  { jours: 7, libelle: "7 jours" },
  { jours: 14, libelle: "14 jours" },
  { jours: 30, libelle: "30 jours" },
];

function delaiInactiviteJours(serverConfig) {
  const valeur = serverConfig?.TwitchDelaiInactiviteJours;
  return valeur === null || valeur === undefined ? DELAI_PAR_DEFAUT_JOURS : Number(valeur);
}

// Vrai quand le délai est écoulé depuis la fin du dernier live.
// Un streamer en live, un délai désactivé ou une date inconnue ne déclenchent jamais le retrait.
function doitExpirerRole({ enLive, dernierLive, maintenant = Date.now(), jours }) {
  if (enLive || !jours || !dernierLive) return false;
  return maintenant - new Date(dernierLive).getTime() >= jours * JOUR_MS;
}

function decrireDelai(jours) {
  if (!jours) return "`jamais` : le rôle reste en place.";
  const libelle = DELAIS_INACTIVITE.find((d) => d.jours === jours)?.libelle ?? `${jours} jours`;
  return `\`${libelle}\` sans live, puis retrait du rôle et du message de live.`;
}

function construireSelectDelai(serverConfig) {
  const actuel = delaiInactiviteJours(serverConfig);
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("TWITCH_DELAI")
      .setPlaceholder("Délai sans live avant de retirer le rôle")
      .addOptions(
        DELAIS_INACTIVITE.map((d) => ({
          label: d.libelle,
          value: String(d.jours),
          default: d.jours === actuel,
        }))
      )
  );
}

module.exports = {
  DELAI_PAR_DEFAUT_JOURS,
  DELAIS_INACTIVITE,
  JOUR_MS,
  delaiInactiviteJours,
  doitExpirerRole,
  decrireDelai,
  construireSelectDelai,
};
