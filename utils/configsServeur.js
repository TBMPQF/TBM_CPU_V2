// Un document ServerConfig par serveur. Si un serveur en a plusieurs (doublon), seul le premier de la liste est retenu :
// les appels trient par _id, donc c'est le plus ancien. Sans cela, chaque document publierait son propre bilan ou rappel.
function uneConfigParServeur(configs) {
  const vus = new Set();
  const retenues = [];
  for (const config of configs) {
    if (vus.has(config.serverID)) continue;
    vus.add(config.serverID);
    retenues.push(config);
  }
  return retenues;
}

module.exports = { uneConfigParServeur };
