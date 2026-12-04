const mongoose = require('mongoose');

const projectSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      required: [true, 'Company ID is required'],
      index: true,
    },
    goalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Goal',
      default: null,
      index: true,
    },
    leadAgentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Agent',
      default: null,
    },
    name: {
      type: String,
      required: [true, 'Project name is required'],
      trim: true,
      maxlength: [140, 'Project name cannot exceed 140 characters'],
    },
    description: {
      type: String,
      default: '',
      trim: true,
      maxlength: [2000, 'Project description cannot exceed 2000 characters'],
    },
    repoUrl: {
      type: String,
      default: '',
      trim: true,
      maxlength: [1000, 'Repository URL cannot exceed 1000 characters'],
    },
    defaultBranch: {
      type: String,
      default: 'main',
      trim: true,
      maxlength: [100, 'Default branch cannot exceed 100 characters'],
    },
    status: {
      type: String,
      enum: ['planned', 'in_progress', 'completed', 'paused'],
      default: 'planned',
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

projectSchema.index({ companyId: 1, status: 1 });
projectSchema.index({ companyId: 1, goalId: 1 });

const Project = mongoose.model('Project', projectSchema);
module.exports = Project;
