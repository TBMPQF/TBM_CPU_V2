"use strict";
// Falconix du serveur, dans /setconfig (section Falconix) : interrupteur du serveur, puis ajout ou retrait pour un membre.
// Le dispatch reste dans Events/interactionCreate.js : ce module ne contient que les actions.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, ModalBuilder, PermissionsBitField, TextInputBuilder, TextInputStyle } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const User = require("../models/experience");
const { buildBaseSelectMenuRow } = require("../utils/menuSetconfig");
const { menuMembre } = require("../utils/saisies");
const { invaliderConfigServeur } = require("../utils/configServeur");
const { falconixActifPour, lireMontantFalconix } = require("../utils/falconixServeur");
const { journaliserAjustementFalconix } = require("../utils/journalFalconix");
const { formaterFalconix } = require("../utils/boutiqueCatalogue");

const MESSAGE_ADMIN_FALCONIX = "Seuls les administrateurs peuvent modifier les Falconix du serveur.";
const MESSAGE_DEMANDE_INVALIDE = "Demande invalide : recommence depuis /setconfig.";
const SENS_VALIDES = ["ajouter", "retirer"];
const FORME_ID_MEMBRE = /^\d{17,20}$/;

function estAdministrateur(interaction) {
  return Boolean(interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator));
}

// Écran « Falconix » de /setconfig : interrupteur du serveur, puis ajout et retrait pour un membre.
function construireVueFalconix(configuration) {
  const actif = falconixActifPour(configuration);
  const embed = new EmbedBuilder()
    .setTitle("`丨𝐂onfiguration des 𝐅alconix丨`")
    .setColor("#c9a227")
    .setDescription(
      actif
        ? [
            "🪙丨**𝐋es 𝐅alconix sont 𝐚ctifs sur ce serveur.**",
            "",
            "- **𝐁outique** : ouverte depuis le bouton « Boutique » de /rank",
            "- **𝐆ains** : bonus du Daily, bingo et prestige",
            "- **𝐑écupération du Daily** : payable en Falconix",
            "",
            "Tu peux aussi en ajouter ou en retirer à un membre.",
          ].join("\n")
        : [
            "🚫丨**𝐋es 𝐅alconix sont 𝐝ésactivés sur ce serveur.**",
            "",
            "- **𝐁outique** : fermée, plus de bouton « Boutique » dans /rank",
            "- **𝐆ains** : plus de Falconix gagnés (Daily, bingo, prestige)",
            "- **𝐑écupération du Daily** : seulement avec un jeton de rattrapage",
            "",
            "Les soldes restent en place : réactiver les Falconix les rend de nouveau disponibles.",
          ].join("\n")
    );

  const rowInterrupteur = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("FALCONIX_TOGGLE")
      .setEmoji("🪙")
      .setLabel(actif ? "𝐃ésactiver les 𝐅alconix" : "𝐀ctiver les 𝐅alconix")
      .setStyle(actif ? ButtonStyle.Danger : ButtonStyle.Success)
  );
  const rowMembre = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("FALCONIX_AJOUTER").setEmoji("➕").setLabel("𝐀jouter à un membre").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("FALCONIX_RETIRER").setEmoji("➖").setLabel("𝐑etirer à un membre").setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [rowInterrupteur, rowMembre, buildBaseSelectMenuRow("after")] };
}

// Bouton « Activer / Désactiver les Falconix » : bascule l'interrupteur, puis redessine l'écran.
async function basculerFalconixServeur(interaction) {
  if (!estAdministrateur(interaction)) {
    return interaction.reply({ content: MESSAGE_ADMIN_FALCONIX, flags: MessageFlags.Ephemeral });
  }
  const serverID = interaction.guild.id;
  const actuel = await ServerConfig.findOne({ serverID });
  const miseAJour = await ServerConfig.findOneAndUpdate(
    { serverID },
    { $set: { falconixActif: !falconixActifPour(actuel) } },
    { upsert: true, returnDocument: 'after' }
  );
  // Écrit d'abord, puis oublie la valeur gardée : boutique, gains et /rank tiennent compte du nouveau réglage tout de suite.
  invaliderConfigServeur(serverID);
  return interaction.update(construireVueFalconix(miseAJour));
}

// Boutons « Ajouter » et « Retirer » : demande le membre, dans un message privé.
async function demanderMembreFalconix(interaction, sens) {
  if (!estAdministrateur(interaction)) {
    return interaction.reply({ content: MESSAGE_ADMIN_FALCONIX, flags: MessageFlags.Ephemeral });
  }
  const ajout = sens === "ajouter";
  return interaction.reply({
    content: ajout ? "Choisis le membre à qui ajouter des Falconix." : "Choisis le membre à qui retirer des Falconix.",
    components: [menuMembre(`FALCONIX_MEMBRE|${sens}`, ajout ? "Membre à créditer" : "Membre à débiter")],
    flags: MessageFlags.Ephemeral,
  });
}

// Menu « membre » : ouvre la fenêtre du montant pour le membre choisi.
async function choisirMembreFalconix(interaction) {
  if (!estAdministrateur(interaction)) {
    return interaction.reply({ content: MESSAGE_ADMIN_FALCONIX, flags: MessageFlags.Ephemeral });
  }
  const sens = interaction.customId.split("|")[1];
  const membreID = interaction.values[0];
  if (!SENS_VALIDES.includes(sens) || !FORME_ID_MEMBRE.test(membreID ?? "")) {
    return interaction.reply({ content: MESSAGE_DEMANDE_INVALIDE, flags: MessageFlags.Ephemeral });
  }
  const fenetre = new ModalBuilder()
    .setCustomId(`FALCONIX_MONTANT|${sens}|${membreID}`)
    .setTitle(sens === "ajouter" ? "Ajouter des Falconix" : "Retirer des Falconix")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("montant")
          .setLabel("Montant en Falconix (1000 maximum)")
          .setPlaceholder("Exemple : 5 ou 2,5")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(8)
      )
    );
  return interaction.showModal(fenetre);
}

// Fenêtre du montant : ajoute ou retire les Falconix du membre, répond en privé et signe le journal des ajustements.
async function enregistrerMontantFalconix(interaction) {
  if (!estAdministrateur(interaction)) {
    return interaction.reply({ content: MESSAGE_ADMIN_FALCONIX, flags: MessageFlags.Ephemeral });
  }
  const [, sens, membreID] = interaction.customId.split("|");
  if (!SENS_VALIDES.includes(sens) || !FORME_ID_MEMBRE.test(membreID ?? "")) {
    return interaction.reply({ content: MESSAGE_DEMANDE_INVALIDE, flags: MessageFlags.Ephemeral });
  }
  const montant = lireMontantFalconix(interaction.fields.getTextInputValue("montant"));
  if (montant === null) {
    return interaction.reply({
      content: "Montant invalide : écris un nombre positif, 1000 maximum, avec au plus 3 décimales (exemple : `2,5`).",
      flags: MessageFlags.Ephemeral,
    });
  }

  const serverID = interaction.guild.id;
  const profil = await User.findOne({ serverID, userID: membreID });
  if (!profil) {
    return interaction.reply({
      content: "Ce membre n'a pas encore de profil sur ce serveur : il doit d'abord écrire ou gagner de l'XP.",
      flags: MessageFlags.Ephemeral,
    });
  }

  // Retrait : écriture conditionnelle, le solde doit encore couvrir le montant (même si un gain est arrivé entre-temps).
  const ajout = sens === "ajouter";
  const filtre = ajout ? { serverID, userID: membreID } : { serverID, userID: membreID, falconix: { $gte: montant } };
  const variation = ajout ? montant : -montant;
  const apres = await User.findOneAndUpdate(filtre, { $inc: { falconix: variation } }, { returnDocument: 'after' });
  if (!apres) {
    return interaction.reply({
      content: ajout
        ? "Ajout impossible : le profil de ce membre n'existe plus. Rien n'a été modifié."
        : `Retrait impossible : le solde de ce membre ne couvre plus \`${formaterFalconix(montant)} Falconix\`. Rien n'a été modifié.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const soldeApres = Number(apres.falconix) || 0;
  const soldeAvant = Math.round((soldeApres - variation) * 1000) / 1000;
  await journaliserAjustementFalconix({
    guild: interaction.guild,
    administrateur: interaction.user,
    membreID,
    sens,
    montant,
    soldeAvant,
    soldeApres,
  });
  return interaction.reply({
    content: `✅ \`${formaterFalconix(montant)} Falconix\` ${ajout ? "ajoutés à" : "retirés à"} <@${membreID}>. Nouveau solde : \`${formaterFalconix(soldeApres)} Falconix\`.`,
    flags: MessageFlags.Ephemeral,
  });
}

module.exports = { construireVueFalconix, basculerFalconixServeur, demanderMembreFalconix, choisirMembreFalconix, enregistrerMontantFalconix };
