import { z } from 'zod';

export const input = z.object({
    api: z.enum(['admin', 'shop']).describe('Which GraphQL API to generate a schema for'),
    schemaFormat: z
        .enum(['sdl', 'json'])
        .default('sdl')
        .describe('Write the schema as SDL, or as the JSON result of the introspection query'),
    out: z
        .string()
        .optional()
        .describe('The directory to write the schema file to. Defaults to the directory of the project'),
    fileName: z
        .string()
        .optional()
        .describe(
            'File name. Defaults to "schema.graphql" for the Admin API and "schema-shop.graphql" for the Shop API, with ".json" for --schema-format json',
        ),
    config: z
        .string()
        .optional()
        .describe(
            'The path to a custom Vendure config file, relative to the current directory or else to the project. Its project is used unless --project is given',
        ),
    project: z
        .string()
        .optional()
        .describe(
            'The directory of the Vendure project, for a monorepo with several. Defaults to the project of --config, or the project at the current directory',
        ),
});

export const output = z.object({
    api: z.enum(['admin', 'shop']),
    schemaFormat: z.enum(['sdl', 'json']),
    file: z.string().describe('The absolute path of the schema file that was written'),
});
