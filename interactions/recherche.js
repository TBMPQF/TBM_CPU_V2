// Recherche de coéquipiers (Apex Legends, Call of Duty) et salons vocaux de jeu : lancement, annulation, ouverture.
// Le dispatch reste dans Events/interactionCreate.js : ce module ne contient que les actions.
const { journaliserErreur } = require("../utils/erreurs");
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags, PermissionsBitField } = require("discord.js");
const SearchMateMessage = require("../models/searchMate");
const VocalChannel = require("../models/vocalGames");

// Gestion de la recherche de mate
const SEARCH_DURATION_MS = 30 * 60 * 1000;
const CANCEL_PREFIX = 'CANCEL_SEARCH_';
async function getOrCleanExisting(interaction) {
  const existing = await SearchMateMessage.findOne({ userId: interaction.user.id, guildId: interaction.guild.id });
  if (!existing) return null;

  const expired = existing.createdAt && (Date.now() - new Date(existing.createdAt).getTime() > SEARCH_DURATION_MS);
  if (expired) {
    await SearchMateMessage.deleteOne({ _id: existing._id }).catch(journaliserErreur("recherche : suppression d'une annonce expirée"));
    return null;
  }

  try {
    const ch = await interaction.client.channels.fetch(existing.channelId).catch(() => null);
    const msg = ch ? await ch.messages.fetch(existing.messageId).catch(() => null) : null;
    if (!msg) {
      await SearchMateMessage.deleteOne({ _id: existing._id }).catch(journaliserErreur("recherche : suppression d'une annonce sans message"));
      return null;
    }
  } catch {
    await SearchMateMessage.deleteOne({ _id: existing._id }).catch(journaliserErreur("recherche : suppression d'une annonce en erreur"));
    return null;
  }
  return existing;
}
async function launchSearch(interaction, { roleName, gameLabel }) {
  const existing = await getOrCleanExisting(interaction);
  if (existing) {
    return interaction.reply({ content: "Doucement, attends tranquillement ! Prends toi un coca et respire.", flags: MessageFlags.Ephemeral });
  }

  const role = interaction.guild.roles.cache.find(r => r.name === roleName);
  if (!role) {
    return interaction.reply({ content: `Je ne trouve pas le rôle **${roleName}**.`, flags: MessageFlags.Ephemeral });
  }

  const expiresAt = new Date(Date.now() + SEARCH_DURATION_MS);
  const expiresUnix = Math.floor(expiresAt.getTime() / 1000);

  const embed = new EmbedBuilder()
    .setTitle('𝐑𝐄𝐂𝐇𝐄𝐑𝐂𝐇𝐄 𝐃𝐄 𝐌𝐀𝐓𝐄 !')
    .setDescription(
      `${role}\n\`${interaction.user.username}\` recherche son mate pour **${gameLabel}** !\n\n` +
      `⏳ **Expire** <t:${expiresUnix}:R>`
    )
    .setColor('Red')
    .setThumbnail(interaction.user.displayAvatarURL({ dynamic: true }));

  const cancelBtn = new ButtonBuilder()
    .setCustomId(`${CANCEL_PREFIX}${interaction.user.id}`)
    .setLabel("Annuler ma recherche")
    .setStyle(ButtonStyle.Secondary);

  const row = new ActionRowBuilder().addComponents(cancelBtn);

  const sent = await interaction.reply({
    embeds: [embed],
    components: [row],
    allowedMentions: { roles: [role.id], users: [] }
  }).then(() => interaction.fetchReply());

  await new SearchMateMessage({
    userId: interaction.user.id,
    guildId: interaction.guild.id,
    channelId: interaction.channel.id,
    messageId: sent.id,
    createdAt: new Date()
  }).save().catch(journaliserErreur("recherche : enregistrement de l'annonce"));

  setTimeout(async () => {
    try {
      const ch = await interaction.client.channels.fetch(sent.channelId).catch(() => null);
      const msg = ch ? await ch.messages.fetch(sent.id).catch(() => null) : null;
      if (msg) await msg.delete().catch(journaliserErreur("recherche : suppression du message d'annonce"));
    } finally {
      await SearchMateMessage.deleteOne({ userId: interaction.user.id, guildId: interaction.guild.id }).catch(journaliserErreur("recherche : suppression de l'annonce"));
    }
  }, SEARCH_DURATION_MS).unref();
}
async function handleCancelSearch(interaction) {
  if (!interaction.customId?.startsWith(CANCEL_PREFIX)) return false;

  const authorId = interaction.customId.slice(CANCEL_PREFIX.length);
  const isAuthor = authorId === interaction.user.id;
  const isStaff  = interaction.member.permissions.has(PermissionsBitField.Flags.ManageMessages);

  if (!isAuthor && !isStaff) {
    await interaction.deferUpdate().catch(journaliserErreur("recherche : accusé de réception"));
    return true;
  }

  await interaction.deferUpdate().catch(journaliserErreur("recherche : accusé de réception"));

  try { await interaction.message.delete().catch(journaliserErreur("recherche : suppression du message")); } catch {}

  await SearchMateMessage.deleteOne({ messageId: interaction.message.id }).catch(journaliserErreur("recherche : suppression de l'annonce (message)"));
  await SearchMateMessage.deleteOne({ userId: authorId, guildId: interaction.guild.id }).catch(journaliserErreur("recherche : suppression de l'annonce (membre)"));

  return true;
}

async function rechercherApex(interaction) {
  await launchSearch(interaction, { roleName: "Apex Legends", gameLabel: "Apex Legends" });
}

async function rechercherCod(interaction) {
  await launchSearch(interaction, { roleName: "Call of Duty", gameLabel: "Call of Duty" });
}

async function ouvrirVocalApex(interaction) {
  const parentChannel = interaction.channel;

  const existingChannel = await VocalChannel.findOne({ userId: interaction.user.id, guildId: interaction.guild.id });

  if (existingChannel) {
    return await interaction.reply({
      content: "Toi.. t'es un sacré coquin ! Tu as déjà un salon d'ouvert non ?",
      flags: MessageFlags.Ephemeral,
    });
  }

  const apexRole = interaction.guild.roles.cache.find(role => role.name === "Apex Legends");

  let permissionOverwrites = [
      {
          id: interaction.guild.roles.everyone.id,
          deny: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Speak, PermissionsBitField.Flags.Connect],
      },
      {
          id: apexRole.id,
          allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Speak, PermissionsBitField.Flags.Connect],
      }
  ];

  try {
      let channel = await interaction.guild.channels.create({
          name: `丨${interaction.user.username}ᴷᴼᴿᴾ`,
          parent: parentChannel.parentId,
          type: ChannelType.GuildVoice,
          userLimit: 3,
          permissionOverwrites: permissionOverwrites,
      });

      const newVocalChannel = new VocalChannel({
          userId: interaction.user.id,
          guildId: interaction.guild.id,
          channelId: channel.id
      });
      await newVocalChannel.save();

      await interaction.reply({ content: 'Ton salon vocal **Apex Legends** a été créé avec succès !', flags: MessageFlags.Ephemeral });
  } catch (error) {
      console.error('[APEX VOCAL] Erreur lors de la création du canal pour Apex Legends:', error);
      await interaction.reply({ content: '**Erreur lors de la création du canal. __Merci__ de patienter...**', flags: MessageFlags.Ephemeral });
  }
}

async function ouvrirVocalCod(interaction) {
  const parentChannel = interaction.channel;
  const existingChannel = await VocalChannel.findOne({ userId: interaction.user.id, guildId: interaction.guild.id });

  if (existingChannel) {
    return await interaction.reply({
      content: "Toi.. t'es un sacré coquin ! Tu as déjà un salon d'ouvert non ?",
      flags: MessageFlags.Ephemeral,
    });
  }

  const codRole = interaction.guild.roles.cache.find(role => role.name === "Call of Duty");
  let permissionOverwrites = [
      {
          id: interaction.guild.roles.everyone.id,
          deny: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Speak, PermissionsBitField.Flags.Connect],
      },
      {
          id: codRole.id,
          allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Speak, PermissionsBitField.Flags.Connect],
      }
  ];

  try {
      let channel = await interaction.guild.channels.create({
          name: `丨${interaction.user.username}ᴷᴼᴿᴾ`,
          parent: parentChannel.parentId,
          type: ChannelType.GuildVoice,
          userLimit: 6,
          permissionOverwrites: permissionOverwrites,
      });

      const newVocalChannel = new VocalChannel({
          userId: interaction.user.id,
          guildId: interaction.guild.id,
          channelId: channel.id
      });
      await newVocalChannel.save();

      await interaction.reply({ content: 'Ton salon vocal **Call of Duty** a été créé avec succès !', flags: MessageFlags.Ephemeral });
  } catch (error) {
      console.error('[COD VOCAL] Erreur lors de la création du canal pour Call of Duty:', error);
      await interaction.reply({ content: '**Erreur lors de la création du canal. __Merci__ de patienter...**', flags: MessageFlags.Ephemeral });
  }
}

module.exports = { CANCEL_PREFIX, handleCancelSearch, rechercherApex, rechercherCod, ouvrirVocalApex, ouvrirVocalCod };
