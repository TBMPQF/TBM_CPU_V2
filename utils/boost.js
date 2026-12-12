// Boost du serveur : Discord publie un message système ; le bot le remplace par un message à son style.
const { journaliserErreur } = require("./erreurs");
const { EmbedBuilder, MessageType } = require("discord.js");
const { enGras } = require("./typographie");

const TYPES_BOOST = [
  MessageType.GuildBoost,
  MessageType.GuildBoostTier1,
  MessageType.GuildBoostTier2,
  MessageType.GuildBoostTier3,
];

function estMessageBoost(message) {
  return TYPES_BOOST.includes(message.type);
}

async function repondreBoost(message) {
  const corps =
    `${message.author}\n` +
    "Tu viens de booster le serveur.\n\n" +
    "◟ Grâce à toi, la communauté avance un peu plus vite.\n" +
    "◟ Profite de tes avantages, et merci de faire vivre le serveur.";

  const embed = new EmbedBuilder()
    .setColor("#b3c7ff")
    .setTitle(`🚀丨${enGras("Merci pour ton boost !")}`)
    .setDescription(enGras(corps))
    .setFooter({
      text: `${enGras("Cordialement, l'équipe")} ${message.guild.name}`,
      iconURL: message.guild.iconURL() ?? undefined,
    })
    .setTimestamp();

  await message.channel
    .send({ embeds: [embed] })
    .catch((erreur) => console.error("[BOOST] Envoi impossible :", erreur));

  // Le message système d'origine est retiré (échoue sans erreur si le bot n'a pas la permission)
  await message.delete().catch(journaliserErreur("boost : suppression du message système"));
}

module.exports = { estMessageBoost, repondreBoost };
