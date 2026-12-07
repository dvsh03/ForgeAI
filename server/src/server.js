require('dotenv').config();
const app = require('./app');
const { connectDB, disconnectDB } = require('./config/db');
const { startWatchdog, stopWatchdog } = require('./services/watchdog');
const { startWakeupWorker, stopWakeupWorker } = require('./services/wakeupQueue');
const { startCronScheduler, stopCronScheduler } = require('./services/cronScheduler');
const { cleanupLegacySharedMemberships } = require('./services/tenantCleanup');

const PORT = process.env.PORT || 5000;

let server;

const startServer = async () => {
  try {
    // Connect to database
    await connectDB();

    // Clean up any legacy auto-enrolled memberships on shared Forge AI workspaces
    await cleanupLegacySharedMemberships();

    // Start 30-second Zombie Lock Watchdog, WakeupQueue consumer, and Cron Scheduler
    startWatchdog();
    startWakeupWorker();
    startCronScheduler();

    server = app.listen(PORT, () => {
      console.log(`=================================================`);
      console.log(`  ForgeAI MERN Backend Server Running            `);
      console.log(`  Port: ${PORT}                                  `);
      console.log(`  Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`  Health Check: http://localhost:${PORT}/api/health`);
      console.log(`=================================================`);
    });
  } catch (err) {
    console.error('[Server Startup Failure]:', err.message);
    process.exit(1);
  }
};

// Graceful shutdown handlers
const shutdown = async (signal) => {
  console.log(`\n[Server] Received ${signal}. Initiating graceful shutdown...`);
  stopWatchdog();
  stopWakeupWorker();
  stopCronScheduler();
  if (server) {
    server.close(async () => {
      console.log('[Server] HTTP listener closed.');
      await disconnectDB();
      process.exit(0);
    });
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    setTimeout(() => process.exit(0), 5000).unref();
  } else {
    process.exit(0);
  }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

if (process.env.NODE_ENV !== 'test') {
  startServer();
}

module.exports = { app, startServer };

