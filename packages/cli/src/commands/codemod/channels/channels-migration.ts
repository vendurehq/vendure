import { log, spinner } from '@clack/prompts';
import path from 'node:path';
import { Node, Project, PropertyAccessExpression, SourceFile, SyntaxKind } from 'ts-morph';

import { defaultManipulationSettings } from '../../../constants.js';
import { findTsConfig } from '../shared/find-ts-config.js';
import { FlagCollector } from '../shared/flag-collector.js';

import { findChannelExtensionPoints } from './extension-points.js';
import { ChannelReadIntent, decideChannelRead, isRequestContextType, TextEdit } from './rules.js';

export const FLAG_PREFIX = '// TODO(v4-channels):';

const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.git']);
const CHANNEL_PROPERTIES = new Set(['channel', 'channelId']);

export interface ChannelRead {
    line: number;
    /** `event` and `settingsScope` are uses of the channel events and settings store scopes */
    property: 'channel' | 'channelId' | 'event' | 'settingsScope';
    action: 'rewrite' | 'flag' | 'skip';
    intent?: ChannelReadIntent;
    /** The rewrite applied, or the flag message */
    detail: string;
}

export interface ChannelsTransformResult {
    /** Reads rewritten to a Store or Market accessor */
    rewritten: number;
    /** Reads left as they are and marked for review */
    flagged: number;
    /** TODO comments inserted; lower than `flagged` when a line has several reads or was flagged before */
    comments: number;
    reads: ChannelRead[];
}

/**
 * Updates reads of `ctx.channel` and `ctx.channelId` for the v4 Channel redesign, where a Channel
 * is split into a Store, a Market, a SalesChannel and a CustomerPool.
 *
 * Only reads on a `RequestContext` from `@vendure/core` are touched. A read is rewritten when its
 * target is clear, for example:
 * - `ctx.channel.pricesIncludeTax` -> `ctx.market?.pricesIncludeTax` (`ctx.store` and `ctx.market` are optional)
 * - `ctx.channel.defaultCurrencyCode` -> `ctx.market?.currencyCode`
 * - `ctx.channel.defaultTaxZone`, `defaultShippingZone`, `taxCountryCode` and `availableLanguageCodes`
 *   -> `ctx.market?.<field>`
 * - `ctx.channel.defaultLanguageCode`, `trackInventory` and `outOfStockThreshold` -> `ctx.store?.<field>`
 * - `ctx.channelId` as the channel of a query on a Store-scoped core entity -> `ctx.storeId`
 * - `ctx.channelId` in a tax zone cache key -> `ctx.marketId`
 *
 * Every other read is marked with a `// TODO(v4-channels):` comment that says why, with the likely
 * replacement. So are uses of the channel event classes, such as `ProductChannelEvent`, and of the
 * settings store's `channel` and `userAndChannel` scopes. Running the codemod twice adds nothing.
 *
 * @param targetPath — Optional absolute path to the project directory.
 *                     If omitted, uses the current working directory.
 */
export async function channelsMigration(targetPath?: string) {
    const s = spinner();
    s.start('Analyzing project...');

    const projectDir = path.resolve(targetPath ?? process.cwd());
    const tsConfigPath = findTsConfig(projectDir);

    let project: Project;
    try {
        project = new Project({
            tsConfigFilePath: tsConfigPath,
            manipulationSettings: defaultManipulationSettings,
            compilerOptions: {
                skipLibCheck: true,
            },
        });
        project.enableLogging(false);
    } catch (e: unknown) {
        s.stop('Failed to initialize project');
        const message = e instanceof Error ? e.message : String(e);
        throw new Error(
            `Could not load TypeScript project: ${message}\n` +
                `Searched in: ${projectDir}\n` +
                `Make sure the tsconfig.json at ${tsConfigPath} is valid.`,
        );
    }

    const sourceFiles = project.getSourceFiles().filter(sf => isProjectFile(sf.getFilePath(), projectDir));
    s.stop(`Found ${sourceFiles.length} TypeScript files (using ${tsConfigPath})`);

    let rewritten = 0;
    let flagged = 0;
    let comments = 0;
    let filesRewritten = 0;
    let filesFlagged = 0;
    for (const sourceFile of sourceFiles) {
        const filePath = sourceFile.getFilePath();
        try {
            const result = transformSourceFile(sourceFile);
            rewritten += result.rewritten;
            flagged += result.flagged;
            comments += result.comments;
            if (result.rewritten > 0) {
                filesRewritten++;
            }
            if (result.flagged > 0) {
                filesFlagged++;
            }
            if (result.rewritten + result.comments > 0) {
                log.info(`Updated: ${filePath} (${result.rewritten} rewritten, ${result.comments} flagged)`);
            }
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            log.warn(`Error processing ${filePath}: ${message}`);
        }
    }

    if (rewritten + comments === 0) {
        log.info(
            flagged > 0
                ? `Nothing to change. ${flagged} reads flagged on an earlier run are marked "TODO(v4-channels)" until updated by hand.`
                : 'Nothing to change: no ctx.channel or ctx.channelId reads found.',
        );
        return;
    }
    const saveSpinner = spinner();
    saveSpinner.start('Saving changes...');
    await project.save();
    saveSpinner.stop(`Done! ${rewritten} reads rewritten across ${filesRewritten} files`);
    if (flagged > 0) {
        log.warn(
            `${flagged} reads in ${filesFlagged} files need a manual update. ` +
                'Search for "TODO(v4-channels)" to find them.',
        );
    }
}

/**
 * Finds the channel reads in one file, applies the rewrites, then inserts the flags, so the
 * flagged positions are final.
 */
export function transformSourceFile(sourceFile: SourceFile): ChannelsTransformResult {
    const reads: ChannelRead[] = [];
    const edits: TextEdit[] = [];
    const flags: Array<{ position: number; message: string }> = [];

    for (const access of findChannelReads(sourceFile)) {
        const line = access.getStartLineNumber();
        const property = access.getName() as ChannelRead['property'];
        const receiver = access.getExpression();
        if (isThisOrSuper(receiver)) {
            // The RequestContext class and its subclasses are rewritten by hand
            reads.push({ line, property, action: 'skip', detail: 'RequestContext implementation' });
            continue;
        }
        const written = getWrittenTarget(access);
        if (written) {
            flags.push({
                position: access.getStart(),
                message:
                    `Writes ${written}: the channel's fields move to the Store and the Market, ` +
                    'which are optional on the RequestContext, so decide by hand where the write belongs.',
            });
            reads.push({ line, property, action: 'flag', intent: 'unknown', detail: 'write' });
            continue;
        }
        const decision = decideChannelRead(access);
        if (decision.action === 'rewrite') {
            edits.push(...decision.edits);
            reads.push({
                line,
                property,
                action: 'rewrite',
                intent: decision.intent,
                detail: decision.reason,
            });
        } else {
            flags.push({ position: access.getStart(), message: decision.message });
            reads.push({ line, property, action: 'flag', intent: decision.intent, detail: decision.message });
        }
    }

    for (const element of findChannelDestructuring(sourceFile)) {
        const property = (element.getPropertyNameNode()?.getText() ??
            element.getName()) as ChannelRead['property'];
        const message =
            `Destructures ${property} from the RequestContext: ` +
            'split it into the Store, Market or SalesChannel the code needs (ctx.storeId, ctx.marketId, ctx.salesChannelId).';
        flags.push({ position: element.getStart(), message });
        reads.push({
            line: element.getStartLineNumber(),
            property,
            action: 'flag',
            intent: 'unknown',
            detail: message,
        });
    }

    for (const use of findChannelExtensionPoints(sourceFile)) {
        flags.push({ position: use.node.getStart(), message: use.message });
        reads.push({
            line: use.node.getStartLineNumber(),
            property: use.kind,
            action: 'flag',
            detail: use.message,
        });
    }

    if (edits.length) {
        sourceFile.replaceWithText(applyEdits(sourceFile.getFullText(), edits));
    }
    const collector = new FlagCollector(sourceFile, FLAG_PREFIX);
    for (const { position, message } of flags) {
        const node = sourceFile.getDescendantAtPos(shiftPosition(position, edits));
        if (node) {
            collector.add(node, message);
        }
    }
    const comments = collector.apply();
    return {
        rewritten: reads.filter(r => r.action === 'rewrite').length,
        flagged: reads.filter(r => r.action === 'flag').length,
        comments,
        reads,
    };
}

function findChannelReads(sourceFile: SourceFile): PropertyAccessExpression[] {
    return sourceFile
        .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
        .filter(access => CHANNEL_PROPERTIES.has(access.getName()) && isRequestContextReceiver(access));
}

function isRequestContextReceiver(access: PropertyAccessExpression): boolean {
    const receiver = access.getExpression();
    if (isThisOrSuper(receiver)) {
        const cls = access.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
        return !!cls && isRequestContextType(cls.getType());
    }
    return isRequestContextType(receiver.getType());
}

function isThisOrSuper(node: Node): boolean {
    return Node.isThisExpression(node) || node.getKind() === SyntaxKind.SuperKeyword;
}

function findChannelDestructuring(sourceFile: SourceFile) {
    return sourceFile.getDescendantsOfKind(SyntaxKind.ObjectBindingPattern).flatMap(pattern => {
        if (!isRequestContextType(pattern.getType())) {
            return [];
        }
        return pattern
            .getElements()
            .filter(element =>
                CHANNEL_PROPERTIES.has(element.getPropertyNameNode()?.getText() ?? element.getName()),
            );
    });
}

const ASSIGNMENT_OPERATORS = new Set([
    SyntaxKind.EqualsToken,
    SyntaxKind.PlusEqualsToken,
    SyntaxKind.MinusEqualsToken,
    SyntaxKind.AsteriskEqualsToken,
    SyntaxKind.AsteriskAsteriskEqualsToken,
    SyntaxKind.SlashEqualsToken,
    SyntaxKind.PercentEqualsToken,
    SyntaxKind.LessThanLessThanEqualsToken,
    SyntaxKind.GreaterThanGreaterThanEqualsToken,
    SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
    SyntaxKind.AmpersandEqualsToken,
    SyntaxKind.BarEqualsToken,
    SyntaxKind.CaretEqualsToken,
    SyntaxKind.AmpersandAmpersandEqualsToken,
    SyntaxKind.BarBarEqualsToken,
    SyntaxKind.QuestionQuestionEqualsToken,
]);

/**
 * Returns the written expression, such as `ctx.channel.pricesIncludeTax`, when the read or the
 * field chain it starts is the target of an assignment, a compound assignment, `++`/`--` or
 * `delete`. A rewrite to `ctx.market?.x = ...` would not compile, and where the value belongs
 * needs a decision.
 */
function getWrittenTarget(access: PropertyAccessExpression): string | undefined {
    // Climb the field chain: ctx.channel, ctx.channel.x, ctx.channel!.x.y
    let target: Node = access;
    for (
        let next = target.getParent();
        next &&
        ((Node.isPropertyAccessExpression(next) && next.getExpression() === target) ||
            (Node.isElementAccessExpression(next) && next.getExpression() === target) ||
            Node.isNonNullExpression(next) ||
            Node.isParenthesizedExpression(next));
        next = target.getParent()
    ) {
        target = next;
    }
    const parent = target.getParent();
    const isWrite =
        (Node.isBinaryExpression(parent) &&
            parent.getLeft() === target &&
            ASSIGNMENT_OPERATORS.has(parent.getOperatorToken().getKind())) ||
        ((Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) &&
            [SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken].includes(parent.getOperatorToken())) ||
        Node.isDeleteExpression(parent);
    return isWrite ? target.getText() : undefined;
}

function applyEdits(text: string, edits: TextEdit[]): string {
    let out = text;
    for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    }
    return out;
}

/** Maps a position in the original text to the text after the edits. */
function shiftPosition(position: number, edits: TextEdit[]): number {
    let shifted = position;
    for (const edit of edits) {
        if (edit.end <= position) {
            shifted += edit.text.length - (edit.end - edit.start);
        }
    }
    return shifted;
}

function isProjectFile(filePath: string, projectDir: string): boolean {
    if (!filePath.startsWith(projectDir + path.sep) || filePath.endsWith('.d.ts')) {
        return false;
    }
    return !path
        .relative(projectDir, filePath)
        .split(path.sep)
        .some(segment => SKIPPED_DIRECTORIES.has(segment));
}
