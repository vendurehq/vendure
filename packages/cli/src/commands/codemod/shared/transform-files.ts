import { SourceFile } from 'ts-morph';

/**
 * The result of transforming one file: the transform's result, or the error it threw.
 */
export interface FileTransformOutcome<R> {
    sourceFile: SourceFile;
    result?: R;
    error?: unknown;
}

/**
 * Transforms each file. A file whose transform throws is restored to its original text, so a
 * half-done transform is never saved.
 */
export function transformFiles<R>(
    sourceFiles: SourceFile[],
    transform: (sourceFile: SourceFile) => R,
): Array<FileTransformOutcome<R>> {
    return sourceFiles.map(sourceFile => {
        const originalText = sourceFile.getFullText();
        try {
            return { sourceFile, result: transform(sourceFile) };
        } catch (error: unknown) {
            sourceFile.replaceWithText(originalText);
            return { sourceFile, error };
        }
    });
}
