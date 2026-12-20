const { EmbedBuilder } = require("discord.js");

// Met à jour le champ « label » de l'embed de /setconfig, puis répond à l'interaction avec cet embed et les composants donnés.
// Le message peut être éphémère : il ne se modifie pas avec message.edit, la mise à jour passe donc par interaction.update.

/**
 * @param {Interaction} interaction
 * @param {string} label
 * @param {string} value
 * @param {Array} [components] composants à afficher ; par défaut, ceux du message actuel
 */

async function updateConfigEmbed(interaction, label, value, components) {
  const options = { components: components ?? interaction.message.components };

  const original = interaction.message?.embeds?.[0];
  if (original) {
    const embed = EmbedBuilder.from(original);

    const regex = new RegExp(
      `📌 \\*\\*${label}\\*\\* : \`.*?\``,
      "u"
    );

    embed.setDescription(
      embed.data.description.replace(
        regex,
        // Fonction de remplacement : une valeur qui contient « $& » ou « $1 » reste telle quelle.
        () => `📌 **${label}** : \`${value}\``
      )
    );
    options.embeds = [embed];
  }

  return interaction.update(options);
}

module.exports = { updateConfigEmbed };
