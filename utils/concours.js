"use strict";
// Concours : lecture de la durée et du nombre de gagnants, tirage au sort, embed, boutons et fin automatique.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");
const Concours = require("../models/concours");
const { enGras } = require("./typographie");

const MINUTE_MS = 60 * 1000;
const DUREE_MIN_MS = MINUTE_MS;
const DUREE_MAX_MS = 30 * 24 * 60 * MINUTE_MS;
const GAGNANTS_MAX = 10;
const COULEUR = "#b3c7ff";
const LIMITE_CONCOURS_ECHUS = 20;

const DUREE_VALIDE = /^\s*(?:\d+\s*(?:jours?|j|d|heures?|h|minutes?|min|mn|m)\s*)+$/i;
const MORCEAU_DUREE = /(\d+)\s*(jours?|j|d|heures?|h|minutes?|min|mn|m)/gi;

// Durée lue dans la fenêtre : « 30min », « 2h », « 1j 12h »… Renvoie des millisecondes, ou null si elle est invalide ou hors bornes.
function lireDuree(texte) {
  const brut = String(texte ?? "");
  if (!DUREE_VALIDE.test(brut)) return null;
  let total = 0;
  for (const [, nombre, unite] of brut.matchAll(MORCEAU_DUREE)) {
    const facteur = /^[jd]/i.test(unite) ? 24 * 60 * MINUTE_MS : /^h/i.test(unite) ? 60 * MINUTE_MS : MINUTE_MS;
    total += Number(nombre) * facteur;
  }
  return total >= DUREE_MIN_MS && total <= DUREE_MAX_MS ? total : null;
}

// Nombre de gagnants : un entier de 1 à 10, sinon null.
function lireNombreGagnants(texte) {
  const brut = String(texte ?? "").trim();
  if (!/^\d{1,2}$/.test(brut)) return null;
  const nombre = Number(brut);
  return nombre >= 1 && nombre <= GAGNANTS_MAX ? nombre : null;
}

// Tirage au sort sans doublon. Les personnes exclues (gagnants précédents) ne sont tirées qu'à défaut d'autres participants.
function tirerGagnants(participants, nombre, { exclus = [], hasard = Math.random } = {}) {
  const melanger = (liste) => {
    const copie = [...liste];
    for (let i = copie.length - 1; i > 0; i--) {
      const j = Math.floor(hasard() * (i + 1));
      [copie[i], copie[j]] = [copie[j], copie[i]];
    }
    return copie;
  };
  const uniques = [...new Set(participants)];
  const nouveaux = melanger(uniques.filter((identifiant) => !exclus.includes(identifiant)));
  const anciens = melanger(uniques.filter((identifiant) => exclus.includes(identifiant)));
  return [...nouveaux, ...anciens].slice(0, Math.min(nombre, uniques.length));
}

const mention = (identifiant) => `<@${identifiant}>`;
const formaterGagnants = (identifiants) => (identifiants.length ? identifiants.map(mention).join(", ") : "Personne n'a participé.");
const horodatage = (date, style) => `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;

// Embed du concours : actif (fin et nombre de gagnants) ou terminé (gagnants tirés).
function embedConcours(concours) {
  const embed = new EmbedBuilder()
    .setColor(COULEUR)
    .setTitle(`${concours.termine ? "🏁" : "🎉"}丨${enGras(concours.termine ? "Concours terminé" : "Concours")} : ${concours.titre}`)
    .setDescription(
      concours.termine
        ? "Le concours est terminé. Un modérateur peut relancer le tirage avec le bouton ci-dessous."
        : "Clique sur **Participer** pour tenter ta chance. Le tirage au sort a lieu à la fin du concours."
    )
    .addFields({ name: "Lot", value: concours.lot });

  if (concours.termine) {
    embed.addFields({ name: "Gagnant(s)", value: formaterGagnants(concours.gagnants) });
  } else {
    embed.addFields(
      { name: "Fin", value: `${horodatage(concours.finAt, "f")} (${horodatage(concours.finAt, "R")})` },
      { name: "Gagnants", value: String(concours.nombreGagnants), inline: true }
    );
  }

  return embed.addFields(
    { name: "Participants", value: String(concours.participants.length), inline: true },
    { name: "Rôle requis", value: concours.roleRequisId ? `<@&${concours.roleRequisId}>` : "Aucun", inline: true }
  );
}

// Boutons du concours : « Participer » tant qu'il est actif, puis « Relancer le tirage » pour un modérateur.
function composantsConcours(concours) {
  const rangee = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("CONCOURS_PARTICIPER")
      .setLabel("Participer")
      .setEmoji("🎉")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(Boolean(concours.termine))
  );
  if (concours.termine) {
    rangee.addComponents(
      new ButtonBuilder().setCustomId("CONCOURS_RELANCER").setLabel("Relancer le tirage").setEmoji("🔁").setStyle(ButtonStyle.Secondary)
    );
  }
  return [rangee];
}

async function trouverSalon(bot, identifiant) {
  return bot.channels.cache.get(identifiant) ?? bot.channels.fetch(identifiant).catch(() => null);
}

// Mise à jour du message du concours et annonce des gagnants dans le salon.
async function annoncerFin(bot, concours) {
  const salon = await trouverSalon(bot, concours.channelId);
  if (!salon) return;

  const message = await salon.messages.fetch(concours.messageId).catch(() => null);
  if (message) {
    await message.edit({ embeds: [embedConcours(concours)], components: composantsConcours(concours) }).catch(() => null);
  }

  const annonce = concours.gagnants.length
    ? `🎉丨${enGras("Félicitations")} ${concours.gagnants.map(mention).join(", ")} ! ${enGras("Vous remportez")} : **${concours.lot}**`
    : `😢丨${enGras("Personne n'a participé")} au concours **${concours.titre}**.`;
  await salon.send({ content: annonce, allowedMentions: { users: concours.gagnants } });
}

// Concours arrivés à leur fin : tirage, enregistrement et annonce. La réclamation est atomique,
// donc un autre passage (ou un redémarrage) ne peut pas annoncer le même concours deux fois.
async function terminerConcoursEchus(bot, maintenant = Date.now()) {
  const echus = await Concours.find({ termine: false, finAt: { $lte: new Date(maintenant) } }).limit(LIMITE_CONCOURS_ECHUS);

  for (const concours of echus) {
    const gagnants = tirerGagnants(concours.participants, concours.nombreGagnants);
    const reclame = await Concours.findOneAndUpdate(
      { _id: concours._id, termine: false },
      { $set: { termine: true, gagnants } },
      { new: true }
    );
    if (!reclame) continue;
    await annoncerFin(bot, reclame).catch((erreur) => console.error("[CONCOURS] Annonce impossible :", erreur?.message ?? erreur));
  }
}

module.exports = {
  lireDuree,
  lireNombreGagnants,
  tirerGagnants,
  formaterGagnants,
  embedConcours,
  composantsConcours,
  terminerConcoursEchus,
};
