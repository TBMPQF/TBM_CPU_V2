# Genere config.json a partir des variables d'environnement.
# jq echappe chaque valeur : un guillemet ou une barre oblique dans un secret ne casse pas le fichier JSON.
jq -n \
  --arg token "$TOKEN" \
  --arg mongourl "$BDD_URL" \
  --arg serveurMinecraftDOMAIN "$MINECRAFT_SERVER_URL" \
  --arg twitchId "$TWITCH_ID" \
  --arg twitchSecret "$TWITCH_SECRET" \
  --arg apexApi "$APEX_API" \
  --arg geniusApi "$GENIUS_API" \
  --arg footballDataToken "$FOOTBALL_DATA_TOKEN" \
  '{
    token: $token,
    mongourl: $mongourl,
    serveurMinecraftDOMAIN: $serveurMinecraftDOMAIN,
    twitch: { clientId: $twitchId, clientSecret: $twitchSecret },
    apex_api: $apexApi,
    genius_api: $geniusApi,
    football_data_token: $footballDataToken
  }' > ./config.json
