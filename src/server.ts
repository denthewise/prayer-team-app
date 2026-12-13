import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { bootstrapAdmin, seedDemo } from './demo.js';
import type { Deps } from './deps.js';
import { MockIdentityProvider, MockPco } from './pco/mock.js';

const config = loadConfig();

if (!config.demo) {
  // The real Planning Center client and OAuth provider are not built yet (they need the church's
  // approval and credentials). Refuse to start rather than run with something half-wired.
  console.error('DEMO_MODE is off, but the real Planning Center connection is not implemented yet. Exiting.');
  process.exit(1);
}

const pco = new MockPco();
const deps: Deps = { config, db: openDb(config.dbPath), pco, idp: new MockIdentityProvider(pco), now: () => new Date() };
seedDemo(deps);
await bootstrapAdmin(deps);

createApp(deps).listen(config.port, () => {
  console.log(`Prayer Team app (DEMO MODE) listening on ${config.baseUrl}`);
});
