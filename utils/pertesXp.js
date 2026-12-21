// Perte d'XP hors récupération (le pari du chifoumi) : quand l'XP restante ne suffit plus pour le niveau actuel, le niveau est
// recalculé, le rôle de niveau suit et la descente est journalisée. Le prestige ne change pas : une perte ne peut pas faire
// passer l'XP sous zéro dans le prestige en cours (le pari est plafonné à l'XP disponible).
const { EmbedBuilder } = require("discord.js");
const User = require("../models/experience");
const { LMAX, niveauDepuisXp } = require("./niveaux");
const { synchroniserRolesNiveau, texteRoleNiveau, texteRolesRetires } = require("./rolesNiveaux");
const { envoyerJournal } = require("./journal");

// `utilisateur` : document relu juste après la perte (son XP est déjà débitée). `contexte` : { auteur, detail }.
// Renvoie la descente faite ({ niveauAvant, niveauApres, rapport }), ou null si le niveau n'a pas baissé.
async function corrigerNiveauApresPerte(guild, member, utilisateur, contexte = {}) {
  const prestige = Math.max(0, Number(utilisateur.prestige) || 0);
  const niveauAvant = Number(utilisateur.level) || 0;
  const niveauApres = Math.min(niveauDepuisXp(utilisateur.xp, prestige), LMAX);
  if (niveauApres >= niveauAvant) return null;

  // Écriture conditionnelle sur l'XP lue : si elle a encore bougé entre-temps, l'écriture qui l'a changée recalcule le niveau.
  const ecrit = await User.updateOne(
    { userID: utilisateur.userID, serverID: utilisateur.serverID, xp: utilisateur.xp },
    { $set: { level: niveauApres } }
  );
  if (!ecrit.modifiedCount) return null;

  const rapport = await synchroniserRolesNiveau(guild, member, utilisateur.serverID, { prestige, niveau: niveauApres });

  const embed = new EmbedBuilder()
    .setColor(rapport.echecs.length ? "Red" : "Orange")
    .setTitle("Descente de niveau")
    .setDescription(contexte.detail ?? "Perte d'XP")
    .addFields(
      { name: "Niveau", value: `\`${niveauAvant}\` → \`${niveauApres}\``, inline: true },
      { name: "Prestige", value: `\`${prestige}\` (inchangé)`, inline: true },
      { name: "XP restante", value: `\`${utilisateur.xp.toLocaleString("fr-FR")}\``, inline: true },
      { name: "Rôle de niveau", value: texteRoleNiveau(rapport) },
      { name: "Rôles retirés", value: texteRolesRetires(rapport) },
    )
    .setTimestamp();
  if (rapport.echecs.length) embed.addFields({ name: "⚠️ Échecs", value: rapport.echecs.join("\n") });
  if (contexte.auteur) {
    embed.setAuthor({
      name: contexte.auteur.tag ?? contexte.auteur.username,
      iconURL: contexte.auteur.displayAvatarURL?.({ dynamic: true }),
    });
  }
  await envoyerJournal(guild, embed, "descenteNiveau");

  return { niveauAvant, niveauApres, rapport };
}

module.exports = { corrigerNiveauApresPerte };
