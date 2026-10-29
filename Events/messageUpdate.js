const { filterMessage } = require("../automod");

module.exports = {
  name: "messageUpdate",
  async execute(oldMessage, newMessage) {
    // Un message propre peut être édité en insulte : on le revérifie comme un nouveau message
    if (newMessage.partial) {
      const fetched = await newMessage.fetch().catch(() => null);
      if (!fetched) return;
    }
    if (oldMessage.content === newMessage.content) return;

    await filterMessage(newMessage);
  },
};
