// Supprime un message. Toute erreur est ignorée : le message peut déjà avoir été effacé.

async function deleteMessage(message) {
  if (message && message.deletable) {
      try {
          await message.delete();
      } catch (error) {
          if (error.code !== 10008) {
              return
          }
      }
  }
}

module.exports = { deleteMessage };
