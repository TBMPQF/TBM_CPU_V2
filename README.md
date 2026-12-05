Bot Discord by TBMPQF, n'hésitez pas a venir sur Discord pour de plus amples informations : [https://discord.gg/『 𝐓𝐁𝐌𝐏𝐐𝐅ᴬᴹᴵᴸʸ 』](https://discord.gg/WURHhGhwBA)

# Ajout d'élément dans le config.json

## Modifier la création du fichier dans le containeur Docker
- Ouvrir le fichier docker/create-config.sh
- Ajouter une ligne `--arg nom "$VARIABLE"` pour la nouvelle variable d'environnement
- Ajouter le champ correspondant dans le filtre JSON (`'{ ... }'`), en utilisant `$nom`
- jq échappe les valeurs : pas besoin de se soucier des guillemets dans les secrets

## Ajouté la variable dans portainer
- Dans la stack TBM_CPU_V2, ajouter la variable d'environnement correspondante à la valeur de la nouvelle entrée du config.json
- Redémarrer la stack avec '*Re-pull image and redeploy*' cochée

## Tests
Les tests simulent yt-dlp, Discord et MongoDB : ils ne demandent ni connexion ni `config.json`. Ils ont besoin de `ffmpeg` dans le PATH.

```bash
npm install
npm test
npm run lint
```