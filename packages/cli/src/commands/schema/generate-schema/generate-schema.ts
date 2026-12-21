import type { GraphQLTypesLoader as GraphQLTypesLoaderType } from '@nestjs/graphql';
import type { VendureConfig } from '@vendure/core';
import fs from 'fs-extra';
import path from 'node:path';

import {
    requireFromProjectCore,
    requireProjectCore,
    withCoreRunningInCli,
} from '../../../shared/project-core.js';

export interface WriteSchemaOptions {
    api: 'admin' | 'shop';
    format: 'sdl' | 'json';
    fileName?: string;
    /** An absolute directory. */
    outputDir: string;
}

/**
 * The absolute path of a file that exists relative to `cwd`. Any other value is returned as it
 * is, because it may be the end of the path of a config file in the project.
 */
export function absoluteIfExists(cwd: string, file: string | undefined): string | undefined {
    if (file === undefined) {
        return undefined;
    }
    const absolute = path.resolve(cwd, file);
    return fs.existsSync(absolute) ? absolute : file;
}

/**
 * Clears the config of the project's Vendure, so that a config loaded before this run does not
 * leak into it. Called before the project's config is loaded.
 */
export function resetProjectConfig(): void {
    requireProjectCore().resetConfig();
}

/**
 * Writes the schema of one API of the project, and returns the absolute path of the file. Core runs
 * in CLI mode while it builds the schema, so that it does not start the services of an app.
 */
export function writeSchema(config: VendureConfig, options: WriteSchemaOptions): Promise<string> {
    return withCoreRunningInCli(() => writeSchemaInCliMode(config, options));
}

async function writeSchemaInCliMode(config: VendureConfig, options: WriteSchemaOptions): Promise<string> {
    // The project's own Vendure. `setConfig` and `getConfig` read and write a
    // singleton held inside the package, and the project's `vendure-config.ts`
    // is compiled against the copy installed in the project. Loading a
    // different copy here would give the two of them separate singletons, so
    // the config written below would not be the config read back.
    const core = requireProjectCore();
    // The GraphQL that the project's core uses, for the same reason as core,
    // and for one more: the schema these functions are given was built by
    // core's copy. Two physical copies of the same version do not recognise
    // each other's types, so printing a core schema with any other copy fails
    // with "Cannot use GraphQLObjectType from another module or realm".
    const { getIntrospectionQuery, graphqlSync, printSchema } =
        requireFromProjectCore<typeof import('graphql')>('graphql');
    await core.setConfig(config);

    const apiType = options.api;
    const typePaths =
        apiType === 'shop' ? core.VENDURE_SHOP_API_TYPE_PATHS : core.VENDURE_ADMIN_API_TYPE_PATHS;

    const runtimeConfig = await core.runPluginConfigurations(core.getConfig());
    const { GraphQLTypesLoader } = requireFromProjectCore<{
        GraphQLTypesLoader: new () => GraphQLTypesLoaderType;
    }>('@nestjs/graphql');
    const typesLoader = new GraphQLTypesLoader();
    const schema = await core.getFinalVendureSchema({
        config: runtimeConfig,
        typePaths,
        typesLoader,
        apiType,
    });
    const ext = options.format === 'sdl' ? 'graphql' : 'json';
    const fileName = options.fileName ?? `schema${apiType === 'shop' ? '-shop' : ''}.${ext}`;
    const outFile = path.join(options.outputDir, fileName);
    if (options.format === 'sdl') {
        fs.writeFileSync(outFile, printSchema(schema));
    } else {
        const jsonSchema = graphqlSync({
            schema,
            source: getIntrospectionQuery(),
        }).data;
        fs.writeFileSync(outFile, JSON.stringify(jsonSchema));
    }
    return outFile;
}
