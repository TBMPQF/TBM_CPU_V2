const mongoose = require('mongoose');

const serverRoleMenuSchema = new mongoose.Schema(
  {
    serverID: {
      type: String,
      required: true,
      index: true
    },

    serverName: {
      type: String,
      required: true
    },

    // Panneau public du salon des rôles : message posté, salon, et s'il reflète la configuration actuelle.
    panneauMessageID: {
      type: String,
      default: null
    },

    panneauChannelID: {
      type: String,
      default: null
    },

    panneauAJour: {
      type: Boolean,
      default: false
    },

    menus: {
      type: [
        {
          menuName: {
            type: String,
            required: true
          },

          emoji: {
            type: String,
            default: null
          },

          roles: {
            type: [
              {
                roleName: {
                  type: String,
                  required: true
                },

                roleId: {
                  type: String,
                  required: true
                },

                // Nom affiché dans le panneau. Les anciens rôles peuvent encore contenir leur emoji ici.
                displayName: {
                  type: String,
                  required: true
                },

                // Emoji affiché devant le nom : Unicode, ou emoji personnalisé du serveur.
                emoji: {
                  type: String,
                  default: null
                },

                description: {
                  type: String,
                  default: null
                }
              }
            ],
            default: []
          }
        }
      ],
      default: []
    }
  },
  {
    versionKey: false,
    strict: true
  }
);

module.exports = mongoose.model(
  'ServerRoleMenu',
  serverRoleMenuSchema,
  'Serveur Rôles Menu'
);
