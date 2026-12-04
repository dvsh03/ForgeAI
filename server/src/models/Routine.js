const mongoose = require('mongoose');

const routineSchema = new mongoose.Schema(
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
      required: [true, 'Assigned agent ID is required'],
      index: true,
    },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      default: null,
    },
    goalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Goal',
      default: null,
    },
    name: {
      type: String,
      required: [true, 'Routine name is required'],
      trim: true,
      maxlength: [140, 'Routine name cannot exceed 140 characters'],
    },
    description: {
      type: String,
      default: '',
      trim: true,
      maxlength: [1000, 'Routine description cannot exceed 1000 characters'],
    },
    cronExpression: {
      type: String,
      required: [true, 'Cron expression is required'],
      trim: true,
      maxlength: [100, 'Cron expression cannot exceed 100 characters'],
    },
    promptTemplate: {
      type: String,
      required: [true, 'Routine instructions are required'],
      maxlength: [6000, 'Routine prompt cannot exceed 6000 characters'],
    },
    priority: {
      type: String,
      enum: ['low', 'medium', 'high', 'urgent'],
      default: 'medium',
    },
    enabled: {
      type: Boolean,
      default: true,
      index: true,
    },
    lastRunAt: {
      type: Date,
      default: null,
    },
    lastIssueId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Issue',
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

routineSchema.index({ companyId: 1, enabled: 1 });

const Routine = mongoose.model('Routine', routineSchema);
module.exports = Routine;
