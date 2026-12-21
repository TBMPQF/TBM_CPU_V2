// Panneau « -playlist setting » : les favoris de la personne qui l'a ouvert, à retirer un par un (menu) ou tous d'un coup.
// Seule cette personne peut s'en servir : son identifiant est dans chaque bouton et chaque menu du panneau.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} = require("discord.js");
const { journaliserErreur } = require("../erreurs");

const PREFIXE = "FAVORIS_";
// Nombre de favoris par page : le menu de retrait ne couvre que la page affichée.
const TAILLE_PAGE = 10;

// Titre affichable : sans espaces superflus, tronqué à la longueur demandée.
const texto = (valeur) => String(valeur ?? "").trim() || "Musique sans titre";
const tronquer = (valeur, longueur) => {
  const complet = texto(valeur);
  return complet.length > longueur ? `${complet.slice(0, longueur - 1)}…` : complet;
};

function formaterDuree(secondes) {
  if (!Number.isFinite(secondes) || secondes <= 0) return "durée inconnue";
  const heures = Math.floor(secondes / 3600);
  const minutes = Math.floor((secondes % 3600) / 60);
  const reste = String(Math.floor(secondes % 60)).padStart(2, "0");
  return heures > 0 ? `${heures}:${String(minutes).padStart(2, "0")}:${reste}` : `${minutes}:${reste}`;
}

const nombreDePages = (total) => Math.max(1, Math.ceil(total / TAILLE_PAGE));

// Les favoris de la personne sur ce serveur, dans l'ordre où ils ont été ajoutés (comme « -playlist »).
function lireFavoris(Favori, serveurId, utilisateurId) {
  return Favori.find({ serverId: serveurId, userId: utilisateurId }).sort({ addedAt: 1 }).lean();
}

// Vue du panneau : une page de favoris, le menu de retrait et la navigation. Sans favori, un message seulement.
// `confirmationTout` remplace les boutons par une demande de confirmation avant de tout retirer.
function construireVue({ favoris, page = 1, auteurId, confirmationTout = false }) {
  const total = favoris.length;
  const pages = nombreDePages(total);
  const pageCourante = Math.min(Math.max(1, Number(page) || 1), pages);

  if (confirmationTout) {
    return {
      embeds: [
        new EmbedBuilder()
          .setColor("Red")
          .setDescription("⚠️丨Retirer **tous** tes favoris de ce serveur ? Cette action est définitive."),
      ],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`${PREFIXE}TOUT_OK:${auteurId}`).setLabel("Tout retirer").setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(`${PREFIXE}PAGE:${auteurId}:${pageCourante}`).setLabel("Annuler").setStyle(ButtonStyle.Secondary),
        ),
      ],
    };
  }

  const boutonFermer = new ButtonBuilder().setCustomId(`${PREFIXE}FERMER:${auteurId}`).setLabel("Fermer").setStyle(ButtonStyle.Secondary);

  if (total === 0) {
    return {
      embeds: [
        new EmbedBuilder()
          .setColor("Purple")
          .setTitle("❤️丨**𝐓es favoris**")
          .setDescription("𝐓u n'as **encore aucun favori** sur ce serveur. Clique sur ❤️ sous une musique pour l'ajouter."),
      ],
      components: [new ActionRowBuilder().addComponents(boutonFermer)],
    };
  }

  const debut = (pageCourante - 1) * TAILLE_PAGE;
  const elements = favoris.slice(debut, debut + TAILLE_PAGE);
  const lignes = elements.map((favori, index) => `**${debut + index + 1}**丨${tronquer(favori.title, 80)} · ${formaterDuree(favori.duration)}`);

  const embed = new EmbedBuilder()
    .setColor("Purple")
    .setTitle("❤️丨**𝐓es favoris sur ce serveur**")
    .setDescription(lignes.join("\n"))
    .setFooter({ text: `Page ${pageCourante}/${pages} · ${total} favori${total > 1 ? "s" : ""}` });

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${PREFIXE}RETIRER:${auteurId}:${pageCourante}`)
    .setPlaceholder("Choisis des musiques à retirer")
    .setMinValues(1)
    .setMaxValues(elements.length)
    .addOptions(
      elements.map((favori) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(tronquer(favori.title, 100))
          .setValue(favori.songKey)
          .setDescription(formaterDuree(favori.duration))
      )
    );

  const navigation = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PREFIXE}PAGE:${auteurId}:${pageCourante - 1}`)
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(pageCourante <= 1),
    new ButtonBuilder()
      .setCustomId(`${PREFIXE}PAGE:${auteurId}:${pageCourante + 1}`)
      .setEmoji("➡️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(pageCourante >= pages),
    new ButtonBuilder().setCustomId(`${PREFIXE}TOUT:${auteurId}`).setLabel("Tout retirer").setStyle(ButtonStyle.Danger),
    boutonFermer,
  );

  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(menu), navigation] };
}

// « -playlist setting » : publie le panneau dans le salon, à la personne qui a tapé la commande.
async function ouvrirPanneauFavoris(salon, Favori, serveurId, auteurId) {
  const favoris = await lireFavoris(Favori, serveurId, auteurId);
  return salon.send(construireVue({ favoris, page: 1, auteurId }));
}

// Boutons et menu du panneau. Renvoie false si l'interaction ne vient pas d'un panneau de favoris.
async function traiterInteractionPanneau(interaction, Favori) {
  const identifiant = typeof interaction.customId === "string" ? interaction.customId : "";
  if (!identifiant.startsWith(PREFIXE)) return false;
  const [action, auteurId, page] = identifiant.slice(PREFIXE.length).split(":");

  if (interaction.user.id !== auteurId) {
    await interaction.reply({ content: ":lock:丨Ce panneau appartient à une autre personne.", flags: MessageFlags.Ephemeral });
    return true;
  }

  const serveurId = interaction.guild.id;
  if (action === "FERMER") {
    await interaction.deferUpdate();
    await interaction.message.delete().catch(journaliserErreur("musique : fermeture du panneau des favoris"));
    return true;
  }

  if (action === "RETIRER") {
    await Favori.deleteMany({ serverId: serveurId, userId: auteurId, songKey: { $in: interaction.values } });
  } else if (action === "TOUT_OK") {
    await Favori.deleteMany({ serverId: serveurId, userId: auteurId });
  }

  const favoris = await lireFavoris(Favori, serveurId, auteurId);
  await interaction.update(
    construireVue({ favoris, page: Number(page) || 1, auteurId, confirmationTout: action === "TOUT" })
  );
  return true;
}

module.exports = { TAILLE_PAGE, construireVue, ouvrirPanneauFavoris, traiterInteractionPanneau, formaterDuree };
