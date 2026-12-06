const mongoose = require('mongoose');

const customToolSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      required: [true, 'Company ID is required'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Tool function name is required'],
      trim: true,
      match: [
        /^[a-zA-Z][a-zA-Z0-9_]{1,63}$/,
        'Tool name must start with a letter and contain 2-64 alphanumeric/underscore characters',
      ],
    },
    displayName: {
      type: String,
      default: '',
      trim: true,
      maxlength: [100, 'Display name cannot exceed 100 characters'],
    },
    description: {
      type: String,
      required: [true, 'Tool description is required'],
      trim: true,
      maxlength: [1000, 'Description cannot exceed 1000 characters'],
    },
    kind: {
      type: String,
      enum: ['http_json', 'mcp_server'],
      default: 'http_json',
    },
    endpointUrl: {
      type: String,
      required: [true, 'Endpoint URL is required'],
      trim: true,
      maxlength: [2000, 'Endpoint URL cannot exceed 2000 characters'],
    },
    httpMethod: {
      type: String,
      enum: ['GET', 'POST', 'PUT', 'PATCH'],
      default: 'POST',
    },
    mcpToolName: {
      type: String,
      default: '',
      trim: true,
      maxlength: [100, 'MCP tool name cannot exceed 100 characters'],
    },
    parametersSchema: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({
        type: 'object',
        properties: {},
      }),
    },
    authHeaderName: {
      type: String,
      default: 'Authorization',
      trim: true,
      maxlength: [80, 'Auth header name cannot exceed 80 characters'],
    },
    authPrefix: {
      type: String,
      default: 'Bearer ',
      maxlength: [40, 'Auth prefix cannot exceed 40 characters'],
    },
    secretKeyName: {
      type: String,
      default: '',
      trim: true,
      uppercase: true,
      maxlength: [64, 'Secret key name cannot exceed 64 characters'],
    },
    isEnabled: {
      type: Boolean,
      default: true,
      index: true,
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

customToolSchema.index({ companyId: 1, name: 1 }, { unique: true });

const CustomTool = mongoose.model('CustomTool', customToolSchema);
module.exports = CustomTool;
