// Perte d'XP : quand le solde restant ne suffit plus pour le prestige ou le niveau actuels, ils baissent. Le rôle de niveau suit
// (utils/rolesNiveaux.js) et la descente est journalisée. Deux origines : le pari du chifoumi (la mise est prise sur l'XP du
// prestige en cours, donc seul le niveau peut baisser) et le malus du Daily (qui peut retirer plus que le gain du jour, et faire
// baisser le prestige aussi).
const { EmbedBuilder } = require("discord.js");
const User = require("../models/experience");
const { LMAX, niveauDepuisXp, etatDepuisCarriere, carriereDerivee } = require("./niveaux");
const { synchroniserRolesNiveau, texteRoleNiveau, texteRolesRetires } = require("./rolesNiveaux");
const { envoyerJournal } = require("./journal");

// Ajoute (variation > 0) ou retire (variation < 0) de l'XP au solde total, et recalcule le prestige, le niveau et l'XP du
// prestige. Le solde ne descend jamais sous zéro. L'écriture est conditionnelle sur l'XP lue : si un gain concurrent est passé
// entre-temps, on relit et on recalcule. La variation étant relative, le résultat reste juste.
// Renvoie { avant, apres } (états { prestige, level, xp }), ou null si la base n'a pas pu être mise à jour.
async function appliquerVariationSolde(serverID, userID, variation) {
  for (let essai = 0; essai < 5; essai += 1) {
    const lue = await User.findOne({ serverID, userID });
    if (!lue) return null;
    const soldeApres = Math.max(0, carriereDerivee(lue) + variation);
    const apres = etatDepuisCarriere(soldeApres);
    const ecrite = await User.findOneAndUpdate(
      { serverID, userID, xp: lue.xp },
      { $set: { prestige: apres.prestige, level: apres.level, xp: apres.xp, careerXP: soldeApres } },
      { returnDocument: "after" }
    );
    if (ecrite) {
      const avant = {
        prestige: Math.max(0, Number(lue.prestige) || 0),
        level: Number(lue.level) || 0,
        xp: Number(lue.xp) || 0,
      };
      return { avant, apres };
    }
  }
  return null;
}

// Recale le rôle de niveau sur l'état d'après (dans tous les cas, pour qu'un niveau stocké de travers ne reste pas affiché) et,
// s'il y a une descente, journalise « Descente de niveau ». Renvoie { descente, rapport, niveauAvant, niveauApres }.
async function enregistrerDescente(guild, member, { serverID, avant, apres, detail, auteur }) {
  const rapport = await synchroniserRolesNiveau(guild, member, serverID, { prestige: apres.prestige, niveau: apres.level });
  const descente = apres.prestige < avant.prestige || apres.level < avant.level;
  if (!descente) return { descente, rapport, niveauAvant: avant.level, niveauApres: apres.level };

  const embed = new EmbedBuilder()
    .setColor(rapport.echecs.length ? "Red" : "Orange")
    .setTitle("Descente de niveau")
    .setDescription(detail ?? "Perte d'XP")
    .addFields(
      { name: "Niveau", value: `\`${avant.level}\` → \`${apres.level}\``, inline: true },
      {
        name: "Prestige",
        value: apres.prestige === avant.prestige ? `\`${apres.prestige}\` (inchangé)` : `\`${avant.prestige}\` → \`${apres.prestige}\``,
        inline: true,
      },
      { name: "XP restante", value: `\`${apres.xp.toLocaleString("fr-FR")}\``, inline: true },
      { name: "Rôle de niveau", value: texteRoleNiveau(rapport) },
      { name: "Rôles retirés", value: texteRolesRetires(rapport) },
    )
    .setTimestamp();
  if (rapport.echecs.length) embed.addFields({ name: "⚠️ Échecs", value: rapport.echecs.join("\n") });
  if (auteur) {
    embed.setAuthor({
      name: auteur.tag ?? auteur.username,
      iconURL: auteur.displayAvatarURL?.({ dynamic: true }),
    });
  }
  await envoyerJournal(guild, embed, "descenteNiveau");

  return { descente, rapport, niveauAvant: avant.level, niveauApres: apres.level };
}

// Pari du chifoumi : seul le niveau peut baisser (le prestige ne change pas). `utilisateur` : document relu juste après la perte
// (son XP est déjà débitée). `contexte` : { auteur, detail }. Renvoie la descente faite ({ niveauAvant, niveauApres, rapport }),
// ou null si le niveau n'a pas baissé.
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

  const { rapport } = await enregistrerDescente(guild, member, {
    serverID: utilisateur.serverID,
    avant: { prestige, level: niveauAvant, xp: utilisateur.xp },
    apres: { prestige, level: niveauApres, xp: utilisateur.xp },
    detail: contexte.detail,
    auteur: contexte.auteur,
  });
  return { niveauAvant, niveauApres, rapport };
}

module.exports = { corrigerNiveauApresPerte, appliquerVariationSolde, enregistrerDescente };
