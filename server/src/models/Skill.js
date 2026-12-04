const mongoose = require('mongoose');

const skillSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      required: [true, 'Company ID is required'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Skill name is required'],
      trim: true,
      maxlength: [120, 'Skill name cannot exceed 120 characters'],
    },
    slug: {
      type: String,
      required: [true, 'Skill slug is required'],
      trim: true,
      lowercase: true,
      maxlength: [120, 'Skill slug cannot exceed 120 characters'],
    },
    category: {
      type: String,
      default: 'general',
      trim: true,
      maxlength: [60, 'Skill category cannot exceed 60 characters'],
    },
    description: {
      type: String,
      default: '',
      trim: true,
      maxlength: [500, 'Skill description cannot exceed 500 characters'],
    },
    contentMarkdown: {
      type: String,
      required: [true, 'Skill content markdown is required'],
      maxlength: [20000, 'Skill markdown cannot exceed 20000 characters'],
    },
    version: {
      type: Number,
      default: 1,
      min: 1,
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

skillSchema.index({ companyId: 1, slug: 1 }, { unique: true });

const Skill = mongoose.model('Skill', skillSchema);
module.exports = Skill;
