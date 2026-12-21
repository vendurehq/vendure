import { log, spinner } from '@clack/prompts';
import { Expression, Node, SourceFile, SyntaxKind } from 'ts-morph';

import { FlagCollector } from '../shared/flag-collector.js';
import { LoadedProject, loadProject } from '../shared/load-project.js';
import { transformFiles } from '../shared/transform-files.js';

export const FLAG_PREFIX = '// TODO(vendure-v4):';

export const ConfigOptionMessages = {
    activeOrderStrategy:
        'orderOptions.activeOrderStrategy takes an array of strategies in v4. Wrap a single strategy in [ ], ' +
        'and spread an existing list into a new one.',
} as const;

/**
 * Updates the VendureConfig options whose shape v4 changed:
 * - `orderOptions.activeOrderStrategy` takes an array only. A single strategy, in a config object
 *   (`orderOptions: { activeOrderStrategy: new X() }`) or in an assignment
 *   (`config.orderOptions.activeOrderStrategy = new X()`), is wrapped in an array. The existing list
 *   inside a new array (`[config.orderOptions.activeOrderStrategy, new X()]`) is spread, so the
 *   array stays flat. A value whose shape is unknown is marked with a `// TODO(vendure-v4):` comment.
 *
 * Running the codemod twice changes nothing.
 *
 * @param targetPath — Optional absolute path to the project directory.
 *                     If omitted, uses the current working directory.
 */
export async function configOptionsMigration(targetPath?: string) {
    const s = spinner();
    s.start('Analyzing project...');
    let loaded: LoadedProject;
    try {
        loaded = loadProject(targetPath);
    } catch (e: unknown) {
        s.stop('Failed to initialize project');
        throw e;
    }
    const { project, tsConfigPath, sourceFiles } = loaded;
    s.stop(`Found ${sourceFiles.length} TypeScript files (using ${tsConfigPath})`);

    let totalChanges = 0;
    let totalFlags = 0;
    let filesChanged = 0;
    // A file whose transform throws is restored, so a half-done transform is never saved
    for (const { sourceFile, result, error } of transformFiles(sourceFiles, transformSourceFile)) {
        const filePath = sourceFile.getFilePath();
        if (!result) {
            const message = error instanceof Error ? error.message : String(error);
            log.warn(`Error processing ${filePath}: ${message}. The file was left unchanged.`);
            continue;
        }
        const { changes, flagged } = result;
        if (changes + flagged > 0) {
            totalChanges += changes;
            totalFlags += flagged;
            filesChanged++;
            log.info(`Updated: ${filePath} (${changes} changes, ${flagged} flagged)`);
        }
    }

    if (totalChanges + totalFlags === 0) {
        log.info(
            'Nothing to change. Places flagged on an earlier run are marked "TODO(vendure-v4)" until updated by hand.',
        );
        return;
    }
    const saveSpinner = spinner();
    saveSpinner.start('Saving changes...');
    await project.save();
    saveSpinner.stop(`Done! ${totalChanges} changes across ${filesChanged} files`);
    if (totalFlags > 0) {
        log.warn(`${totalFlags} places need a manual update. Search for "TODO(vendure-v4)" to find them.`);
    }
}

type ValueAction = 'none' | 'wrap' | 'flag';

/**
 * Rewrites each value of `orderOptions.activeOrderStrategy` in the file. Edits first, then flags,
 * so the flagged positions are final.
 */
export function transformSourceFile(sourceFile: SourceFile): { changes: number; flagged: number } {
    const values = findActiveOrderStrategyValues(sourceFile);
    let changes = 0;
    const toFlag: Expression[] = [];
    const plans = values.map(value => ({ value, action: planValue(value) }));
    // Spreads are inserted from the end of the file, so the earlier positions stay valid
    const listReads = values
        .map(value => unwrap(value))
        .flatMap(value => (Node.isArrayLiteralExpression(value) ? value.getElements() : []))
        .filter(element => isActiveOrderStrategyRead(element))
        .sort((a, b) => b.getStart() - a.getStart());
    for (const element of listReads) {
        element.replaceWithText(`...${element.getText()}`);
        changes++;
    }
    for (const { value, action } of plans) {
        if (value.wasForgotten()) {
            continue;
        }
        if (action === 'wrap') {
            value.replaceWithText(`[${value.getText()}]`);
            changes++;
        } else if (action === 'flag') {
            toFlag.push(value);
        }
    }
    const flags = new FlagCollector(sourceFile, FLAG_PREFIX);
    for (const value of toFlag) {
        if (!value.wasForgotten()) {
            flags.add(value, ConfigOptionMessages.activeOrderStrategy);
        }
    }
    return { changes, flagged: flags.apply() };
}

/**
 * The values assigned to `orderOptions.activeOrderStrategy`: the initializer of the property in an
 * `orderOptions` object literal, and the right side of an assignment to `<x>.orderOptions.activeOrderStrategy`.
 */
function findActiveOrderStrategyValues(sourceFile: SourceFile): Expression[] {
    const values: Expression[] = [];
    for (const property of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
        const initializer = property.getInitializer();
        const owner = property.getParent().getParent();
        if (
            initializer &&
            property.getName() === 'activeOrderStrategy' &&
            Node.isPropertyAssignment(owner) &&
            owner.getName() === 'orderOptions'
        ) {
            values.push(initializer);
        }
    }
    for (const binary of sourceFile.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
        if (
            binary.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
            isActiveOrderStrategyRead(binary.getLeft())
        ) {
            values.push(binary.getRight());
        }
    }
    return values;
}

/** `<x>.orderOptions.activeOrderStrategy`, as read or written. */
function isActiveOrderStrategyRead(node: Node): boolean {
    if (!Node.isPropertyAccessExpression(node) || node.getName() !== 'activeOrderStrategy') {
        return false;
    }
    const owner = node.getExpression();
    return Node.isPropertyAccessExpression(owner) && owner.getName() === 'orderOptions';
}

function planValue(value: Expression): ValueAction {
    const inner = unwrap(value);
    if (Node.isArrayLiteralExpression(inner) || isActiveOrderStrategyRead(inner)) {
        return 'none';
    }
    if (Node.isNewExpression(inner) || Node.isObjectLiteralExpression(inner)) {
        return 'wrap';
    }
    const type = inner.getType();
    if (type.isArray() || type.isTuple()) {
        return 'none';
    }
    if (type.isAny() || type.isUnknown() || type.isUnion() || !type.isObject()) {
        return 'flag';
    }
    return 'wrap';
}

function unwrap(value: Expression): Expression {
    let current: Expression = value;
    while (Node.isParenthesizedExpression(current) || Node.isAsExpression(current)) {
        current = current.getExpression();
    }
    return current;
}
