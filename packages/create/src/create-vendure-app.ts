import { createRequire } from 'node:module';

import { defaultAssetsDir, main } from './cli.js';
import { extension } from './extension/index.js';

const packageJson = createRequire(import.meta.url)('../package.json') as { version: string };

void main(process.argv, {
    version: packageJson.version,
    assetsDir: defaultAssetsDir(),
    extension,
}).then(code => {
    process.exitCode = code;
});
