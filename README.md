Bot Discord by TBMPQF, n'hésitez pas a venir sur Discord pour de plus amples informations : [https://discord.gg/『 𝐓𝐁𝐌𝐏𝐐𝐅ᴬᴹᴵᴸʸ 』](https://discord.gg/WURHhGhwBA)

# Ajout d'élément dans le config.json

## Modifier la création du fichier dans le containeur Docker
- Ouvrir le fichier docker/create-config.sh
- Ajouter une ligne `--arg nom "$VARIABLE"` pour la nouvelle variable d'environnement
- Ajouter le champ correspondant dans le filtre JSON (`'{ ... }'`), en utilisant `$nom`
- jq échappe les valeurs : pas besoin de se soucier des guillemets dans les secrets

## Ajouter la variable dans Dockhand
- Dans la stack '*tbm-cpu-v2*', ajouter la variable d'environnement correspondante à la valeur de la nouvelle entrée du config.json
- Redémarrer la stack avec '*Enregistrer et deployer*'

## Recherche YouTube refusée (« pas un robot »)
Si les logs affichent `[MUSIC] … pas un robot`, YouTube refuse les requêtes du serveur. Le remède le plus efficace : les cookies d'un compte YouTube dédié (à ne pas utiliser avec un compte personnel).
- Exporter les cookies de ce compte au format Netscape (extension de navigateur « Get cookies.txt LOCALLY », par exemple).
- Rendre le fichier accessible dans le conteneur (fichier monté dans la stack).
- Dans Portainer, ajouter la variable `YTDLP_COOKIES` avec le chemin du fichier dans le conteneur, puis cocher « Re-pull image and redeploy ».
- Au démarrage, les logs affichent `[MUSIC] Test de recherche ytsearch : OK` quand la recherche répond.

## EventSub Twitch (désactivé par défaut)

Twitch peut prévenir le bot par WebSocket (EventSub) dès qu'un streamer passe en direct : le bot lance alors un passage tout de suite, au lieu d'attendre le suivant (60 s). Le polling reste en place et couvre tous les streamers.

Limites Twitch : le WebSocket exige un jeton utilisateur, et le coût des abonnements `stream.online` est plafonné à 10 pour un compte qui n'a pas autorisé l'app. Au-delà, les streamers restent suivis par le polling seul.

Activation :

1. Autoriser le compte Twitch du bot (une fois) :

   ```bash
   docker exec -it <conteneur> node scripts/autoriser-twitch-eventsub.js
   ```

2. Ajouter `"eventsub": true` dans le bloc `twitch` de `config.json`, puis redémarrer le bot.

Le refresh_token est gardé dans la collection `Jeton EventSub Twitch`. Twitch le laisse expirer après 30 jours sans usage : si l'activation tarde, relance le script avant de passer le réglage à `true`.

## Tests
Les tests simulent yt-dlp, Discord et MongoDB : ils ne demandent ni connexion ni `config.json`. Ils ont besoin de `ffmpeg` dans le PATH.

```bash
npm install
npm test
npm run lint
```

## Sauvegarde MongoDB

Le workflow `.github/workflows/sauvegarde-mongo.yml` exporte chaque nuit (03h17 UTC) toutes les collections de la base, au
format JSON compressé. Les fichiers sont publiés comme artefact GitHub, conservé 14 jours. On peut aussi le lancer à la main :
onglet **Actions**, « Sauvegarde MongoDB », **Run workflow**.

Le workflow ne fait rien tant que le secret `MONGO_URI_SAUVEGARDE` n'existe pas (Settings, Secrets and variables, Actions).
La base doit accepter les connexions depuis les runners GitHub. Les sauvegardes contiennent les données des membres : ne les
laisser accessibles qu'aux personnes qui en ont besoin.

Sauvegarde en local :

```bash
MONGO_URI_SAUVEGARDE="mongodb://..." node scripts/sauvegarde-mongo.js sauvegarde
```

Restauration d'une collection (`mongoimport` fait partie de MongoDB Database Tools) :

```bash
gunzip -c sauvegarde/<collection>.jsonl.gz | mongoimport --uri "$URI" --db <base> --collection <collection>
```

Sur une collection non vide, ajouter `--drop` pour la remplacer : sans cela, les documents déjà présents provoquent des erreurs
de doublon.
