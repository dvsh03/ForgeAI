const Company = require('../models/Company');

/**
 * Removes legacy auto-enrolled `member` entries from shared "Forge AI" / "FORGE"
 * workspaces so previously registered users only retain access to companies they
 * own or explicitly administer.
 */
async function cleanupLegacySharedMemberships() {
  try {
    const sharedCompanies = await Company.find({
      $or: [{ name: 'Forge AI' }, { issuePrefix: 'FORGE' }],
    });

    let updatedCount = 0;
    for (const company of sharedCompanies) {
      if (!Array.isArray(company.members) || company.members.length === 0) continue;

      const ownerIdStr = company.ownerUserId ? company.ownerUserId.toString() : null;
      const filtered = company.members.filter((m) => {
        const memberIdStr = m.userId ? m.userId.toString() : null;
        if (ownerIdStr && memberIdStr === ownerIdStr) return true;
        return m.role === 'owner' || m.role === 'admin';
      });

      if (filtered.length !== company.members.length) {
        company.members = filtered;
        await company.save();
        updatedCount += 1;
      }
    }

    if (updatedCount > 0) {
      console.log(`[TenantCleanup] Removed legacy auto-enrolled memberships from ${updatedCount} workspace(s).`);
    }
    return updatedCount;
  } catch (err) {
    console.warn('[TenantCleanup] Failed to clean legacy shared memberships:', err.message);
    return 0;
  }
}

module.exports = { cleanupLegacySharedMemberships };
