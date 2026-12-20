// Écran « Configuration du Bingo » de /setconfig : état, salon, réglages et dernières manches.
// Toutes les actions du bingo redessinent cet écran avec cette même fonction, pour qu'il reste identique partout.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} = require("discord.js");
const { buildBaseSelectMenuRow } = require("./menuSetconfig");
const { COULEUR_SETCONFIG, estDefini, ligneStatut, boutonSalon, boutonReinitialiser } = require("./ecranSetconfig");
const { ETAT_DB, INDICES, FREQUENCES, SILENCE, lireReglages, formaterDuree } = require("./bingoReglages");

const FORMAT_QUAND = new Intl.DateTimeFormat("fr-FR", {
  weekday: "short",
  day: "2-digit",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Paris",
});

// Les cinq dernières manches, la plus récente en premier.
function lignesHistorique(historique) {
  const parties = (historique ?? []).slice(-5).reverse();
  if (parties.length === 0) return "Aucune manche pour l'instant.";
  return parties.map((partie) => {
    const quand = partie.date ? `<t:${Math.floor(new Date(partie.date).getTime() / 1000)}:d> · ` : "";
    const resultat = partie.gagnantID
      ? `🏆 <@${partie.gagnantID}> en ${formaterDuree(partie.tempsSecondes)}`
      : "⏳ personne";
    return `${quand}${resultat} (nombre ${partie.numero})`;
  }).join("\n");
}

function construireEcranBingo({ serverConfig, bingoDoc }) {
  const reglages = lireReglages(bingoDoc);
  const actif = (bingoDoc?.etat || "").trim() === ETAT_DB.ACTIF;
  const salon = bingoDoc?.bingoChannelName || serverConfig?.bingoChannelName || null;
  const salonDefini = estDefini(salon);
  const indicesActifs = INDICES.filter((indice) => reglages.indices.includes(indice.valeur)).map((indice) => indice.libelle);
  const texteIndices = indicesActifs.length > 0 ? indicesActifs.join(", ") : "aucun";
  const texteRole = reglages.roleID ? `<@&${reglages.roleID}>` : "aucun";

  const description = [
    "🎲丨**𝐋e bingo surprise du serveur !**",
    "",
    `- **𝐋a surprise ?** 𝐔ne manche tombe ${FREQUENCES[reglages.frequence].phrase}, jamais entre ${SILENCE.debut} h et ${SILENCE.fin} h (heure de Paris) 🕒`,
    "- **𝐋ancer une manche** la démarre tout de suite, sans attendre la prochaine 🎲",
    "",
    ligneStatut("📌", "𝐒alon actuel", salon),
    ligneStatut("💡", "𝐈ndices", texteIndices),
    `⏱️ **𝐃urée** : \`${reglages.dureeMinutes} min\` · 🔢 **𝐏lage** : \`1 à ${reglages.plage}\``,
    `🎁 **𝐗P des participants** : \`${reglages.xpParticipation || "aucune"}\` · 🎭 **𝐑ôle mentionné** : ${texteRole}`,
    "",
    `**𝐃ernières manches**\n${lignesHistorique(bingoDoc?.historique)}`,
    "",
    actif ? "𝐀𝐂𝐓𝐈𝐅" : "𝐈𝐍𝐀𝐂𝐓𝐈𝐅",
  ].join("\n");

  const embed = new EmbedBuilder()
    .setTitle("`丨𝐂onfiguration du 𝐁ingo丨`")
    .setDescription(description)
    .setThumbnail("https://i.postimg.cc/kXX65JVy/image-2026-01-04-214848313.png")
    .setColor(COULEUR_SETCONFIG);
  if (actif && bingoDoc?.nextBingoTime) {
    embed.setFooter({ text: `◟𝐏rochain bingo : ${FORMAT_QUAND.format(new Date(bingoDoc.nextBingoTime))}` });
  }

  // Ligne 1 : état et actions
  const boutonPrincipal = new ButtonBuilder()
    .setCustomId(actif ? "BINGO_DISABLE" : "BINGO_PUSH")
    .setLabel(actif ? "𝐃ésactiver" : "𝐀ctiver")
    .setStyle(actif ? ButtonStyle.Danger : ButtonStyle.Primary);
  if (!actif) boutonPrincipal.setEmoji("✔️");
  const ligneActions = new ActionRowBuilder().addComponents(
    boutonPrincipal,
    new ButtonBuilder()
      .setCustomId("BINGO_LANCER")
      .setLabel("𝐋ancer une manche")
      .setEmoji("🎲")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!actif || !salonDefini),
    boutonSalon("BINGO_BUTTON", salonDefini),
    boutonReinitialiser("BINGO_DESAC", !salonDefini && !actif),
  );

  // Ligne 2 : indices envoyés pendant la manche (aucun coché = aucun indice)
  const ligneIndices = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("BINGO_INDICES")
      .setPlaceholder("丨𝐈ndices envoyés pendant la manche")
      .setMinValues(0)
      .setMaxValues(INDICES.length)
      .addOptions(INDICES.map((indice) => new StringSelectMenuOptionBuilder()
        .setLabel(indice.libelle)
        .setDescription(indice.description)
        .setValue(indice.valeur)
        .setDefault(reglages.indices.includes(indice.valeur)))),
  );

  // Ligne 3 : réglages, chacun passe à la valeur suivante à chaque clic
  const ligneReglages = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("BINGO_REGLAGE_frequence")
      .setLabel(`𝐅réquence : ${FREQUENCES[reglages.frequence].court}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("BINGO_REGLAGE_dureeMinutes")
      .setLabel(`𝐃urée : ${reglages.dureeMinutes} min`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("BINGO_REGLAGE_plage")
      .setLabel(`𝐏lage : 1 à ${reglages.plage}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("BINGO_REGLAGE_xpParticipation")
      .setLabel(`𝐗P participants : ${reglages.xpParticipation || "aucune"}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("BINGO_ROLE_RETIRER")
      .setLabel("𝐑etirer le rôle")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!reglages.roleID),
  );

  // Ligne 4 : rôle mentionné au lancement d'une manche
  const ligneRole = new ActionRowBuilder().addComponents(
    new RoleSelectMenuBuilder()
      .setCustomId("BINGO_ROLE_SELECT")
      .setPlaceholder("丨𝐑ôle mentionné au lancement d'une manche")
      .setMinValues(1)
      .setMaxValues(1),
  );

  // Ligne 5 : navigation de /setconfig, comme sur les autres écrans
  return {
    embeds: [embed],
    components: [ligneActions, ligneIndices, ligneReglages, ligneRole, buildBaseSelectMenuRow("after")],
  };
}

module.exports = { construireEcranBingo };
