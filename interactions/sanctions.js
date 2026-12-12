"use strict";
// Sanctions manuelles par menu : /sanction propose les sanctions, une fenêtre demande la raison, puis la sanction part dans le journal.
// Les droits et la hiérarchie sont revérifiés à chaque étape : un menu ouvert plus tôt ne suffit pas.
const { journaliserErreur } = require("../utils/erreurs");
const { ActionRowBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const automod = require("../automod");
const { enregistrerEntree } = require("../utils/casier");
const { embedModeration, envoyerJournal } = require("../utils/journal");
const { SANCTIONS, SEUIL_MUTE, choixSanctions, formaterDuree, permissionDe, verifierCible } = require("../utils/sanctions");
const { menuChoix } = require("../utils/saisies");
const { signalerErreur } = require("../utils/erreursInteraction");
const { enGras } = require("../utils/typographie");

// Les identifiants portent le membre visé, et la sanction choisie pour la fenêtre.
const PREFIXE_TYPE_SANCTION = "SANCTION_TYPE_";
const PREFIXE_RAISON_SANCTION = "SANCTION_RAISON_";
const CHAMP_RAISON = "SANCTION_RAISON_CHAMP";
const IDENTIFIANT_DISCORD = /^\d{17,20}$/;
const MESSAGE_INTROUVABLE = { content: "😵丨Cette sanction n'existe plus. Relance `/sanction` sur le membre.", flags: MessageFlags.Ephemeral };
const MESSAGE_DROIT = { content: enGras("🔒丨Tu n'as pas le droit d'appliquer cette sanction."), flags: MessageFlags.Ephemeral };
const MESSAGE_ECHEC = enGras("😵丨La sanction n'a pas pu être appliquée. Vérifie que j'ai les permissions et que mon rôle est au-dessus de celui du membre.");

// /sanction : le menu n'est visible que par la personne qui l'ouvre.
async function ouvrirMenuSanction(interaction, utilisateur) {
  return interaction.reply({
    content: enGras(`Choisis la sanction pour **${utilisateur.tag}**.`),
    components: [menuChoix(`${PREFIXE_TYPE_SANCTION}${utilisateur.id}`, "Choisis la sanction", choixSanctions())],
    flags: MessageFlags.Ephemeral,
  });
}

// Le choix ouvre la fenêtre qui demande la raison. Les droits sont vérifiés avant d'afficher la fenêtre.
async function choisirSanction(interaction) {
  try {
    const valeur = interaction.values[0];
    const identifiant = interaction.customId.slice(PREFIXE_TYPE_SANCTION.length);
    const sanction = SANCTIONS[valeur];
    if (!sanction || !IDENTIFIANT_DISCORD.test(identifiant)) {
      return await interaction.reply(MESSAGE_INTROUVABLE);
    }
    if (!interaction.memberPermissions?.has(permissionDe(sanction))) {
      return await interaction.reply(MESSAGE_DROIT);
    }
    const fenetre = new ModalBuilder()
      .setCustomId(`${PREFIXE_RAISON_SANCTION}${valeur}_${identifiant}`)
      .setTitle(`Sanction : ${sanction.libelle}`.slice(0, 45))
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId(CHAMP_RAISON)
            .setLabel("Raison (le membre la lira en message privé)")
            .setStyle(TextInputStyle.Paragraph)
            .setMinLength(1)
            .setMaxLength(300)
            .setRequired(true)
        )
      );
    return await interaction.showModal(fenetre);
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "Sanction (choix)" });
  }
}

// Message privé envoyé au membre sanctionné.
function contenuMembre(nomServeur, sanction, detail, raison) {
  const duree = detail ? ` · ${detail}` : "";
  return {
    content: `${enGras(`📣丨Tu as reçu une sanction sur ${nomServeur}.`)}\n**${sanction.libelle}**${duree}\nRaison : ${raison}`,
  };
}

// La fenêtre est soumise : la sanction est vérifiée, appliquée, enregistrée au casier et publiée dans le journal.
async function appliquerSanction(interaction) {
  const [, , valeur, identifiant] = interaction.customId.split("_");
  const sanction = SANCTIONS[valeur];
  if (!sanction || !IDENTIFIANT_DISCORD.test(identifiant ?? "")) {
    return interaction.reply(MESSAGE_INTROUVABLE);
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    if (!interaction.memberPermissions?.has(permissionDe(sanction))) {
      return await interaction.editReply(MESSAGE_DROIT);
    }
    const { guild, user: auteur } = interaction;
    const raison = interaction.fields.getTextInputValue(CHAMP_RAISON).trim();
    const moderateur = await guild.members.fetch(auteur.id);
    const cible = await guild.members.fetch(identifiant).catch(() => null);

    const refus = verifierCible({
      auteur: { id: auteur.id, positionRole: moderateur.roles.highest.position },
      cible: cible && {
        id: cible.id,
        positionRole: cible.roles.highest.position,
        moderable: cible.moderatable,
        expulsable: cible.kickable,
        bannable: cible.bannable,
      },
      bot: { id: interaction.client.user.id },
      proprietaireId: guild.ownerId,
      sanction,
    });
    if (refus) return await interaction.editReply({ content: refus });

    const detail = sanction.minutes ? formaterDuree(sanction.minutes) : "";
    const identite = { userId: cible.id, guildId: guild.id, userName: cible.user.username, guildName: guild.name };
    const trace = { type: sanction.type, detail, raison, auteurId: auteur.id, auteurNom: auteur.username };

    // Le message privé part avant l'expulsion ou le bannissement : ensuite, il ne pourrait plus être envoyé.
    await cible.user.send(contenuMembre(guild.name, sanction, detail, raison)).catch(journaliserErreur("sanction : message privé au membre"));

    let detailJournal = detail;
    if (sanction.type === "avertissement") {
      const casier = await enregistrerEntree(identite, trace, { compte: 1 });
      detailJournal = `Total : ${casier.warnings} avertissement${casier.warnings > 1 ? "s" : ""}`;
      if (casier.warnings >= SEUIL_MUTE) await automod.muteMember(cible, casier);
    } else {
      if (sanction.type === "timeout") await cible.timeout(sanction.minutes * 60 * 1000, raison);
      else if (sanction.type === "expulsion") await cible.kick(raison);
      else await cible.ban({ reason: raison, deleteMessageSeconds: 0 });
      await enregistrerEntree(identite, trace);
    }

    await envoyerJournal(guild, embedModeration({
      titre: `${sanction.emoji}丨${enGras(sanction.libelle)}`,
      auteur,
      champs: [
        { name: "Membre", value: `${cible.user.tag} · <@${cible.id}>`, inline: true },
        { name: "Modérateur", value: `<@${auteur.id}>`, inline: true },
        { name: "Détail", value: detailJournal, inline: true },
        { name: "Raison", value: raison },
      ],
    }), "sanctions");

    return await interaction.editReply({
      content: `✅丨${enGras(`Sanction appliquée sur ${cible.user.tag} : ${sanction.libelle}.`)}`,
    });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "Sanction", message: MESSAGE_ECHEC });
  }
}

module.exports = { ouvrirMenuSanction, choisirSanction, appliquerSanction, PREFIXE_TYPE_SANCTION, PREFIXE_RAISON_SANCTION };
