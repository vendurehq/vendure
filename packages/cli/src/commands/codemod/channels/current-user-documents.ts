import fs from 'fs-extra';
import type { DocumentNode, SelectionSetNode } from 'graphql';
import { SourceFile } from 'ts-morph';

import { findGraphqlTemplates, graphql, maskSubstitutions } from '../shared/graphql-templates.js';

import { ApiMessages } from './api-breaks.js';
import { PlannedFlag } from './entity-shapes.js';

/** Fields whose selection is a CurrentUser: `me`, and the login mutations through `... on CurrentUser`. */
const CURRENT_USER_FIELDS = new Set(['me']);

/**
 * Finds `channels` selected on a CurrentUser in a GraphQL document: in `me`, and in fragments and
 * inline fragments on `CurrentUser`. Returns the offset of each, or undefined when the text is
 * not a GraphQL document.
 */
export function findCurrentUserChannels(text: string): number[] | undefined {
    let document: DocumentNode;
    try {
        document = graphql().parse(text);
    } catch {
        return undefined;
    }
    const offsets: number[] = [];
    const walk = (selectionSet: SelectionSetNode, isCurrentUser: boolean) => {
        for (const selection of selectionSet.selections) {
            if (selection.kind === graphql().Kind.FIELD) {
                if (isCurrentUser && selection.name.value === 'channels') {
                    offsets.push(selection.loc?.start ?? 0);
                } else if (selection.selectionSet) {
                    walk(selection.selectionSet, CURRENT_USER_FIELDS.has(selection.name.value));
                }
            } else if (selection.kind === graphql().Kind.INLINE_FRAGMENT) {
                const typeName = selection.typeCondition?.name.value;
                walk(selection.selectionSet, typeName ? typeName === 'CurrentUser' : isCurrentUser);
            }
        }
    };
    for (const definition of document.definitions) {
        if (definition.kind === graphql().Kind.OPERATION_DEFINITION) {
            walk(definition.selectionSet, false);
        } else if (definition.kind === graphql().Kind.FRAGMENT_DEFINITION) {
            walk(definition.selectionSet, definition.typeCondition.name.value === 'CurrentUser');
        }
    }
    return offsets;
}

/** Flags `CurrentUser.channels` in the `gql` and `graphql` templates of a file. */
export function planCurrentUserTemplateFlags(sourceFile: SourceFile): PlannedFlag[] {
    const flags: PlannedFlag[] = [];
    for (const template of findGraphqlTemplates(sourceFile)) {
        const start = template.getStart() + 1;
        const source = sourceFile.getFullText().slice(start, template.getEnd() - 1);
        if (!source.includes('channels')) {
            continue;
        }
        for (const offset of findCurrentUserChannels(maskSubstitutions(template, start, source)) ?? []) {
            flags.push({ position: start + offset, message: ApiMessages.currentUserChannels });
        }
    }
    return flags;
}

export const GRAPHQL_FLAG_PREFIX = '# TODO(vendure-v4):';

/**
 * Adds a `# TODO(vendure-v4):` comment above each `CurrentUser.channels` selection of a `.graphql`
 * file, unless an earlier run added it. Returns the number of comments added, or undefined when
 * the file is not a GraphQL document.
 */
export async function flagCurrentUserChannelsInFile(filePath: string): Promise<number | undefined> {
    const source = await fs.readFile(filePath, 'utf-8');
    const offsets = findCurrentUserChannels(source);
    if (!offsets) {
        return undefined;
    }
    const comment = `${GRAPHQL_FLAG_PREFIX} ${ApiMessages.currentUserChannels}`;
    let output = source;
    let added = 0;
    const lineStarts = [...new Set(offsets.map(offset => source.lastIndexOf('\n', offset - 1) + 1))];
    // Last first, so earlier positions stay valid
    for (const lineStart of lineStarts.sort((a, b) => b - a)) {
        const previousLine =
            source
                .slice(0, Math.max(lineStart - 1, 0))
                .split('\n')
                .pop() ?? '';
        if (lineStart > 0 && previousLine.trim() === comment) {
            continue;
        }
        const indent = /^[ \t]*/.exec(source.slice(lineStart))?.[0] ?? '';
        output = output.slice(0, lineStart) + `${indent}${comment}\n` + output.slice(lineStart);
        added++;
    }
    if (added) {
        await fs.writeFile(filePath, output, 'utf-8');
    }
    return added;
}
