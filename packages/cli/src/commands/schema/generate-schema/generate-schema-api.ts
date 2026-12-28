import type { VendureConfig } from '@vendure/core';

import type { WriteSchemaOptions } from './generate-schema.js';

/**
 * @description
 * Writes the GraphQL schema of one API of a Vendure project to a file, without running the
 * `vendure schema` command. Use it to feed a code generator from a script.
 *
 * The schema is built by the `@vendure/core` that the project in the working directory installs,
 * so call it from the project's directory. Plugins run their `configuration` functions, so the
 * schema includes what they extend.
 *
 * @example
 * ```ts
 * import { generateSchema } from '@vendure/cli';
 * import { config } from './src/vendure-config';
 *
 * const file = await generateSchema(config, { api: 'admin', format: 'sdl', outputDir: process.cwd() });
 * ```
 *
 * @returns The absolute path of the file written.
 */
export async function generateSchema(config: VendureConfig, options: WriteSchemaOptions): Promise<string> {
    const { resetProjectConfig, writeSchema } = await import('./generate-schema.js');
    resetProjectConfig();
    return writeSchema(config, options);
}

export type { WriteSchemaOptions as GenerateSchemaOptions } from './generate-schema.js';
