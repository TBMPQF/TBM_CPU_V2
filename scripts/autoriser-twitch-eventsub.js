// Autorisation du compte Twitch du bot pour EventSub WebSocket. À lancer une fois, puis à relancer si Twitch révoque l'accès
// ou si la fonction reste inutilisée plus de 30 jours (le refresh_token expire alors).
//
//   docker exec -it <conteneur> node scripts/autoriser-twitch-eventsub.js
//
// Le script affiche une adresse et un code, à saisir avec le compte Twitch du bot. Seul le refresh_token est enregistré en
// base (collection « Jeton EventSub Twitch ») ; le bot en tire un jeton d'accès au démarrage.
const mongoose = require("mongoose");
const config = require("../config.json");
const { autoriserParAppareil } = require("../utils/eventsubTwitch");
const { requeteJson } = require("../utils/http");
const JetonEventSub = require("../models/jetonEventSubTwitch");

async function principal() {
  await mongoose.connect(config.mongourl);
  try {
    const refreshToken = await autoriserParAppareil({
      clientId: config.twitch.clientId,
      requete: requeteJson,
      afficher: (texte) => console.log(texte),
    });
    await JetonEventSub.updateOne(
      { cle: "principal" },
      { $set: { refreshToken, misAJourLe: new Date() } },
      { upsert: true },
    );
    console.log('Autorisation enregistrée. Ajoute "eventsub": true dans le bloc "twitch" de config.json, puis redémarre le bot.');
  } finally {
    await mongoose.disconnect();
  }
}

principal().catch((erreur) => {
  console.error("Échec de l'autorisation :", erreur?.message ?? erreur);
  process.exitCode = 1;
});
