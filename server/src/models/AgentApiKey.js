const mongoose = require('mongoose');

const agentApiKeySchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      required: [true, 'Company ID is required'],
      index: true,
    },
    agentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Agent',
      required: [true, 'Agent ID is required'],
      index: true,
    },
    label: {
      type: String,
      required: [true, 'Key label is required'],
      trim: true,
      maxlength: [100, 'Key label cannot exceed 100 characters'],
    },
    tokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    maskedPreview: {
      type: String,
      required: true,
    },
    scopes: {
      type: [String],
      default: ['issues:read', 'issues:write', 'comments:write', 'mcp'],
    },
    lastUsedAt: {
      type: Date,
      default: null,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    createdByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

agentApiKeySchema.index({ companyId: 1, agentId: 1 });

const AgentApiKey = mongoose.model('AgentApiKey', agentApiKeySchema);
module.exports = AgentApiKey;
