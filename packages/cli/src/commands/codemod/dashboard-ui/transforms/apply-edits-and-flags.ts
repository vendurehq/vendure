import { SourceFile } from 'ts-morph';

import { FlagCollector } from '../../shared/flag-collector.js';
import { applyEdits, shiftPosition, TextEdit } from '../../shared/text-edits.js';

export interface TransformResult {
    changes: number;
    /** The TODO comments added */
    flagged: number;
}

/** A place which needs a manual update, at a position in the text before the edits. */
export interface PositionedFlag {
    position: number;
    message: string;
}

/** Applies the edits, then writes a `// TODO(vendure-v4):` comment above each flag. */
export function applyEditsAndFlags(
    sourceFile: SourceFile,
    edits: TextEdit[],
    flags: PositionedFlag[],
): number {
    if (edits.length) {
        sourceFile.replaceWithText(applyEdits(sourceFile.getFullText(), edits));
    }
    const collector = new FlagCollector(sourceFile, '// TODO(vendure-v4):');
    for (const { position, message } of flags) {
        const node = sourceFile.getDescendantAtPos(shiftPosition(position, edits));
        if (node) {
            collector.add(node, message);
        }
    }
    return collector.apply();
}
