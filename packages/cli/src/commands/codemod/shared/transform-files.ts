import { getHeapStatistics } from 'node:v8';
import { SourceFile } from 'ts-morph';

import { report } from './report.js';

/**
 * The result of transforming one file: the transform's result, or the error it threw.
 */
export interface FileTransformOutcome<R> {
    sourceFile: SourceFile;
    result?: R;
    error?: unknown;
}

/** The share of the heap limit from which {@link transformFiles} warns that memory may run out. */
const HEAP_WARNING_RATIO = 0.75;
const MB = 1024 * 1024;

/**
 * Transforms each file. A file whose transform throws is restored to its original text, so a
 * half-done transform is never saved.
 *
 * Node.js aborts when its heap is full, which no code can catch, so a warning that names the memory
 * setting is reported once, while the run still can.
 */
export function transformFiles<R>(
    sourceFiles: SourceFile[],
    transform: (sourceFile: SourceFile) => R,
): Array<FileTransformOutcome<R>> {
    let warned = false;
    return sourceFiles.map(sourceFile => {
        warned ||= warnIfHeapIsAlmostFull();
        const originalText = sourceFile.getFullText();
        try {
            return { sourceFile, result: transform(sourceFile) };
        } catch (error: unknown) {
            sourceFile.replaceWithText(originalText);
            return { sourceFile, error };
        }
    });
}

function warnIfHeapIsAlmostFull(): boolean {
    const { used_heap_size: used, heap_size_limit: limit } = getHeapStatistics();
    if (used < limit * HEAP_WARNING_RATIO) {
        return false;
    }
    // Twice the limit in use, and at least 8 GB
    const suggestedMb = Math.max(8192, Math.floor((limit * 2) / MB / 1024) * 1024);
    report.warn(
        `The codemod uses ${Math.round(used / MB)} MB of the ${Math.round(limit / MB)} MB that Node.js may use. ` +
            'If it stops with an "out of memory" error, no TypeScript file was changed: run it again with the environment variable ' +
            `NODE_OPTIONS=--max-old-space-size=${suggestedMb}.`,
    );
    return true;
}
