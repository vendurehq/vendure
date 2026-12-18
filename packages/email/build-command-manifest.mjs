// Writes lib/vendure-commands.json from the `vendure email` command declarations, after tsc has
// compiled them. The CLI reads the manifest to list the commands without loading their code.
import { writeCommandManifest } from '@vendure/common/lib/command/manifest';
import fs from 'node:fs';

const { commands } = await import('./lib/cli/index.js');
const { name, version } = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf-8'));
await writeCommandManifest(new URL('./lib', import.meta.url).pathname, name, version, commands);
