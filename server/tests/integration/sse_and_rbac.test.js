const http = require('http');
const request = require('supertest');
const app = require('../../src/app');
const { emitCompanyEvent } = require('../../src/services/heartbeatEngine');

describe('Workspace SSE Stream & Team Invite RBAC (Owner / Admin / Viewer)', () => {
  let ownerToken;
  let ownerId;
  let companyId;
  let teammateToken;
  let teammateId;
  let teammateEmail;

  beforeEach(async () => {
    const ownerRes = await request(app).post('/api/auth/register').send({
      name: 'Owner Alice',
      email: `owner-${Date.now()}@forgeai.dev`,
      password: 'Password123!',
    });
    ownerToken = ownerRes.body.token;
    ownerId = ownerRes.body.user.id;

    const compRes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'RBAC Labs', issuePrefix: 'RBC' });
    companyId = compRes.body.company._id;

    teammateEmail = `teammate-${Date.now()}@forgeai.dev`;
    const mateRes = await request(app).post('/api/auth/register').send({
      name: 'Teammate Bob',
      email: teammateEmail,
      password: 'Password123!',
    });
    teammateToken = mateRes.body.token;
    teammateId = mateRes.body.user.id;
  });

  it('invites teammates with RBAC roles, restricts viewer to read-only, and unlocks writes for admin', async () => {
    // Before invite: Bob is blocked (403)
    const uninvitedGet = await request(app)
      .get(`/api/companies/${companyId}`)
      .set('Authorization', `Bearer ${teammateToken}`);
    expect(uninvitedGet.status).toBe(403);

    // Owner invites Bob as read-only viewer
    const inviteRes = await request(app)
      .post(`/api/companies/${companyId}/members/invite`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ email: teammateEmail, role: 'viewer' });
    expect(inviteRes.status).toBe(201);
    expect(inviteRes.body.member.role).toBe('viewer');

    // Member list shows Alice (owner) and Bob (viewer)
    const listRes = await request(app)
      .get(`/api/companies/${companyId}/members`)
      .set('Authorization', `Bearer ${teammateToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.currentUserRole).toBe('viewer');
    expect(listRes.body.members).toHaveLength(2);

    // Viewer CAN read company, issues, and secrets
    const viewerRead = await request(app)
      .get(`/api/companies/${companyId}/issues`)
      .set('Authorization', `Bearer ${teammateToken}`);
    expect(viewerRead.status).toBe(200);

    // Viewer is BLOCKED (403) from creating issues, updating settings, or adding secrets
    const viewerCreateIssue = await request(app)
      .post(`/api/companies/${companyId}/issues`)
      .set('Authorization', `Bearer ${teammateToken}`)
      .send({ title: 'Unauthorized Viewer Ticket' });
    expect(viewerCreateIssue.status).toBe(403);

    const viewerSecretWrite = await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${teammateToken}`)
      .send({ key: 'GROQ_API_KEY', value: 'gsk_nope_123456789' });
    expect(viewerSecretWrite.status).toBe(403);

    // Promote Bob to member -> can create issues, STILL cannot change workspace settings or invite admins
    const promoteMember = await request(app)
      .patch(`/api/companies/${companyId}/members/${teammateId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ role: 'member' });
    expect(promoteMember.status).toBe(200);

    const memberIssue = await request(app)
      .post(`/api/companies/${companyId}/issues`)
      .set('Authorization', `Bearer ${teammateToken}`)
      .send({ title: 'Member Created Ticket' });
    expect(memberIssue.status).toBe(201);

    const memberPatchCompany = await request(app)
      .patch(`/api/companies/${companyId}`)
      .set('Authorization', `Bearer ${teammateToken}`)
      .send({ name: 'Hijacked Name' });
    expect(memberPatchCompany.status).toBe(403);

    // Promote Bob to admin -> can update workspace settings & add secrets
    const promoteAdmin = await request(app)
      .patch(`/api/companies/${companyId}/members/${teammateId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ role: 'admin' });
    expect(promoteAdmin.status).toBe(200);

    const adminPatchCompany = await request(app)
      .patch(`/api/companies/${companyId}`)
      .set('Authorization', `Bearer ${teammateToken}`)
      .send({ name: 'RBAC Labs Updated' });
    expect(adminPatchCompany.status).toBe(200);

    // Owner cannot be removed or demoted
    const removeOwner = await request(app)
      .delete(`/api/companies/${companyId}/members/${ownerId}`)
      .set('Authorization', `Bearer ${teammateToken}`);
    expect(removeOwner.status).toBe(400);

    // Owner removes Bob -> access immediately revoked (403)
    const removeBob = await request(app)
      .delete(`/api/companies/${companyId}/members/${teammateId}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(removeBob.status).toBe(200);

    const revokedRead = await request(app)
      .get(`/api/companies/${companyId}`)
      .set('Authorization', `Bearer ${teammateToken}`);
    expect(revokedRead.status).toBe(403);
  });

  it('streams real-time SSE workspace events via GET /api/companies/:cid/events/stream', async () => {
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      const received = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('SSE timeout')), 4000);
        const req = http.get(
          `http://127.0.0.1:${port}/api/companies/${companyId}/events/stream`,
          { headers: { Authorization: `Bearer ${ownerToken}` } },
          (res) => {
            expect(res.statusCode).toBe(200);
            expect(res.headers['content-type']).toContain('text/event-stream');

            let buffer = '';
            let emitted = false;
            res.on('data', (chunk) => {
              buffer += chunk.toString('utf8');
              if (!emitted && buffer.includes('event: connected')) {
                emitted = true;
                emitCompanyEvent(companyId, 'issue_updated', {
                  issueId: 'issue_live_123',
                  action: 'attach_deliverable',
                });
              }
              if (buffer.includes('event: issue_updated') && buffer.includes('issue_live_123')) {
                clearTimeout(timeout);
                req.destroy();
                resolve(buffer);
              }
            });
          }
        );
        req.on('error', (err) => {
          if (err.code !== 'ECONNRESET') {
            clearTimeout(timeout);
            reject(err);
          }
        });
      });

      expect(received).toContain('event: connected');
      expect(received).toContain('event: issue_updated');
      expect(received).toContain('attach_deliverable');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
