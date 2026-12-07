import fs from 'fs-extra';
import type * as GraphQL from 'graphql';
import path from 'node:path';
import { Node, SourceFile, SyntaxKind, TemplateLiteral } from 'ts-morph';

import { requireFromProject } from '../../../shared/project-core.js';

import { SKIPPED_DIRECTORIES } from './load-project.js';

const GRAPHQL_TAGS = new Set(['gql', 'graphql']);

let graphqlModule: typeof GraphQL | undefined;

/**
 * The project's `graphql` package. It is not a dependency of the CLI, so a globally installed
 * CLI does not have it (see {@link requireFromProject}); every Vendure project does.
 */
export function graphql(): typeof GraphQL {
    graphqlModule ??= requireFromProject<typeof GraphQL>('graphql');
    return graphqlModule;
}

/**
 * Finds the GraphQL documents of a file: `gql` / `graphql` tagged templates and `graphql(...)` calls.
 */
export function findGraphqlTemplates(sourceFile: SourceFile): TemplateLiteral[] {
    const templates: TemplateLiteral[] = [];
    for (const tagged of sourceFile.getDescendantsOfKind(SyntaxKind.TaggedTemplateExpression)) {
        if (GRAPHQL_TAGS.has(tagged.getTag().getText())) {
            templates.push(tagged.getTemplate());
        }
    }
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const [firstArgument] = call.getArguments();
        if (
            GRAPHQL_TAGS.has(call.getExpression().getText()) &&
            firstArgument &&
            (Node.isNoSubstitutionTemplateLiteral(firstArgument) || Node.isTemplateExpression(firstArgument))
        ) {
            templates.push(firstArgument);
        }
    }
    return templates;
}

/**
 * Replaces each `${...}` in the template text with spaces, keeping line breaks so offsets and
 * line numbers still match.
 */
export function maskSubstitutions(template: TemplateLiteral, textStart: number, text: string): string {
    if (!Node.isTemplateExpression(template)) {
        return text;
    }
    const chars = [...text];
    let previousLiteralEnd = template.getHead().getEnd();
    for (const span of template.getTemplateSpans()) {
        const literal = span.getLiteral();
        // From the `${` that ends the previous literal to the `}` that starts this one
        const from = previousLiteralEnd - 2 - textStart;
        const to = literal.getStart() + 1 - textStart;
        for (let i = from; i < to; i++) {
            if (chars[i] !== '\n') {
                chars[i] = ' ';
            }
        }
        previousLiteralEnd = literal.getEnd();
    }
    return chars.join('');
}

/** Finds the `.graphql` and `.gql` files under the directory, skipping build and dependency folders. */
export async function findGraphqlFiles(dir: string): Promise<string[]> {
    const files: string[] = [];
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) {
            continue;
        }
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...(await findGraphqlFiles(fullPath)));
        } else if (/\.(graphql|gql)$/.test(entry.name)) {
            files.push(fullPath);
        }
    }
    return files;
}
