// Starts the Vendure 3 server of the fixture shop (seed/v3-config.mjs) on a database, with a
// Vendure 3 release from npm, and keeps it running until the process gets SIGTERM. Its job queue
// processes no jobs: as during a rolling upgrade, no v3 worker runs. v3-fixtures.js runs it in a
// child process (`startV3Server()`):
//
//   V3_SERVER_REQUEST='{"installDir":"...","dbConnectionOptions":{...}}' node v3-server.mjs
//
// It prints `V3_SERVER_LISTENING <port>` once the server listens, or exits with an error.
import { createRequire } from 'node:module';
import path from 'node:path';

import { createV3Config } from './seed/v3-config.mjs';

const { installDir, dbConnectionOptions } = JSON.parse(process.env.V3_SERVER_REQUEST ?? '{}');
const v3Require = createRequire(path.join(installDir, 'package.json'));
const core = v3Require('@vendure/core');
const typeorm = v3Require('typeorm');

const app = await core.bootstrap(
    createV3Config({ core, typeorm }, { ...dbConnectionOptions, synchronize: false }),
);
process.on('SIGTERM', () => {
    app.close().finally(() => process.exit(0));
});
console.log(`V3_SERVER_LISTENING ${app.getHttpServer().address().port}`);
