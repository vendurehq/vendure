import { UPGRADE_ENTITY_MAPPING_FILE } from '@vendure/common/lib/upgrade-steps';
import fs from 'fs-extra';
import path from 'node:path';
import { CallExpression, Node, Project, PropertyAccessExpression, SourceFile, SyntaxKind } from 'ts-morph';

import { coreSymbolName } from '../shared/core-symbols.js';
import { FlagCollector } from '../shared/flag-collector.js';
import { findGraphqlFiles } from '../shared/graphql-templates.js';
import { LoadedProject, loadProject } from '../shared/load-project.js';
import { report } from '../shared/report.js';
import { applyEdits, shiftPosition, TextEdit } from '../shared/text-edits.js';
import { transformFiles } from '../shared/transform-files.js';

import {
    planApiBreaks,
    planApiOptionsRenames,
    planPriceApiRenames,
    renameOutOfStockField,
} from './api-breaks.js';
import { flagCurrentUserChannelsInFile, planCurrentUserTemplateFlags } from './current-user-documents.js';
import {
    EntityMessages,
    EntityShapePlan,
    mappedEntity,
    planEntityShapes,
    PlannedFlag,
    removeStaleFlags,
    updateCoreImports,
} from './entity-shapes.js';
import { findChannelExtensionPoints } from './extension-points.js';
import { EntityShape, readMappingFile, writeStarterMapping } from './mapping-file.js';
import {
    ChannelReadIntent,
    decideChannelRead,
    isRequestContextType,
    UNINFERRED_SCOPE,
    unwrap,
} from './rules.js';

export const FLAG_PREFIX = '// TODO(vendure-v4):';

/**
 * The prefixes of earlier versions of this codemod. A comment with one of them and the same
 * message counts as present, so a project migrated with an earlier version gets no second copy.
 */
export const LEGACY_FLAG_PREFIXES = [
    '// TODO(v4-channels):',
    '// TODO(v4-channels P1-1):',
    '// TODO(v4-channels P1-6):',
];

/** The comments of all v4 codemods: they share a prefix, so the summary does not claim them as its own. */
const TODO_COMMENT = /^[ \t]*(?:\/\/|#) TODO\((?:vendure-v4|v4-channels)[^)]*\):/gm;

/**
 * Matches a file which may hold something for the rules: each name they look for contains one of
 * these. A file without a match is skipped, since walking and type checking every file of a large
 * project takes more memory than Node.js has by default. A rule for another name adds it here.
 */
const NAMES_OF_RULES = new RegExp(
    [
        'channel',
        'deserialize',
        'userHasPermissions',
        'userHasAllPermissions',
        'createAdministratorAndUser',
        'SessionCacheStrategy',
        'applyPriceAdjustmentsIfStale',
        'useGlobalOutOfStockThreshold',
    ].join('|'),
    'i',
);

const CHANNEL_PROPERTIES = new Set(['channel', 'channelId']);

export interface ChannelRead {
    line: number;
    /** `event` and `settingsScope` are uses of the channel events and settings store scopes */
    property: 'channel' | 'channelId' | 'event' | 'settingsScope';
    action: 'rewrite' | 'flag' | 'skip';
    intent?: ChannelReadIntent;
    /** The rewrite applied, or the flag message */
    detail: string;
    /** Notes written above a rewrite, for later migration steps */
    notes?: string[];
}

export interface ChannelsTransformResult {
    /** Reads, entities and API calls rewritten */
    rewritten: number;
    /** Reads, entities and API uses left as they are and marked for review */
    flagged: number;
    /**
     * TODO comments inserted: one per flagged line and message, plus the notes on rewrites. None for
     * a comment already there from an earlier run.
     */
    comments: number;
    reads: ChannelRead[];
    /** The ChannelAware entities declared in the file that have no shape in the mapping file */
    unmapped: string[];
}

export interface ChannelsTransformOptions {
    /** The shape of each ChannelAware entity, from the mapping file */
    entityShapes?: Map<string, EntityShape>;
}

/**
 * Updates reads of `ctx.channel` and `ctx.channelId` for the v4 Channel redesign, where a Channel
 * is split into a Store, a Market, a SalesChannel and a CustomerPool.
 *
 * Only reads on a `RequestContext` from `@vendure/core` are touched. A read is rewritten when its
 * target is clear, for example:
 * - `ctx.channel.pricesIncludeTax` -> `ctx.market.pricesIncludeTax`
 * - `ctx.channel.defaultCurrencyCode` -> `ctx.market.currencyCode`
 * - `ctx.channel.defaultTaxZone`, `defaultShippingZone`, `taxCountryCode` and `availableLanguageCodes`
 *   -> `ctx.market.<field>`
 * - `ctx.channel.defaultLanguageCode`, `trackInventory` and `outOfStockThreshold` -> `ctx.store.<field>`
 * - `ctx.channelId` as the channel of a query on a Store-scoped core entity -> `ctx.storeId`
 * - `ctx.channelId` in a tax zone cache key -> `ctx.marketId`
 *
 * The rewrites use a plain `.`, never `?.`. `ctx.store` and `ctx.market` are optional, so in a
 * strict project tsc reports each rewritten read, and at runtime the read throws in a global
 * context, which has no Store or Market. Store-scoped work there fails loudly rather than reading
 * `undefined`. An existing `?.` or `!` on the read is kept.
 *
 * Every other read is marked with a `// TODO(vendure-v4):` comment that says why, with the likely
 * replacement. So are uses of the channel event classes, such as `ProductChannelEvent`, and of the
 * settings store's `channel` and `userAndChannel` scopes.
 *
 * Each `ChannelAware` entity of the project gets the shape that `vendure-v4-entities.json` in the
 * project root names: its `implements` clause, its `channels` relation and its
 * `findOneInChannel()` / `findInChannel()` / `findByIdsInChannel()` reads are rewritten. An entity
 * without a shape is flagged and added to the file with a `null` shape, which the user then fills in.
 * The same reads of a core entity become the Store reads when v4 scopes it to Stores, and are
 * flagged otherwise.
 *
 * The permission checks take a Store target instead of a Channel id, and the other changed role
 * and order APIs are flagged, among them `CurrentUser.channels` in GraphQL documents. The static
 * `RequestContext.deserialize()` becomes `RequestContextService.deserialize()`, or is flagged.
 *
 * Running the codemod twice adds nothing, and a comment written by an earlier version with the
 * `// TODO(v4-channels):` prefix counts as present.
 *
 * @param targetPath — Optional absolute path to the project directory.
 *                     If omitted, uses the current working directory.
 */
export async function channelsMigration(targetPath?: string) {
    report.progress('Analyzing project...');

    let loaded: LoadedProject;
    try {
        loaded = loadProject(targetPath);
    } catch (e: unknown) {
        report.info('Failed to initialize project');
        throw e;
    }
    const { project, projectDir, tsConfigPath, sourceFiles } = loaded;
    const mapping = readMappingFile(projectDir);
    const graphqlFiles = await findGraphqlFiles(projectDir);
    report.info(
        `Found ${sourceFiles.length} TypeScript and ${graphqlFiles.length} GraphQL files (using ${tsConfigPath})`,
    );
    warnIfRequestContextLacksScopes(project, projectDir);
    for (const name of mapping.invalid) {
        report.warn(
            `${UPGRADE_ENTITY_MAPPING_FILE}: "${name}" has no valid shape, so it is treated as unmapped. ` +
                'Use StoreAware, StoreRecord, Owned, PoolScoped or Child.',
        );
    }

    let rewritten = 0;
    let comments = 0;
    let todoComments = 0;
    let filesWithTodo = 0;
    const countTodoComments = (text: string) => {
        const count = text.match(TODO_COMMENT)?.length ?? 0;
        todoComments += count;
        filesWithTodo += count ? 1 : 0;
    };
    let filesRewritten = 0;
    const unmapped: string[] = [];
    const transform = (sourceFile: SourceFile) => {
        const result = transformSourceFile(sourceFile, { entityShapes: mapping.shapes });
        // The syntax tree wrappers of all files together take much memory
        sourceFile.forgetDescendants();
        return result;
    };
    for (const { sourceFile, result, error } of transformFiles(sourceFiles, transform)) {
        const filePath = sourceFile.getFilePath();
        if (!result) {
            const message = error instanceof Error ? error.message : String(error);
            report.warn(`Error processing ${filePath}: ${message}. The file was left unchanged.`);
            continue;
        }
        rewritten += result.rewritten;
        unmapped.push(...result.unmapped);
        comments += result.comments;
        if (result.rewritten > 0) {
            filesRewritten++;
        }
        if (result.rewritten + result.comments > 0) {
            report.info(
                `Updated: ${filePath} (${result.rewritten} places rewritten, ${result.flagged} flagged)`,
            );
        }
    }

    for (const sourceFile of sourceFiles) {
        countTodoComments(sourceFile.getFullText());
    }

    for (const filePath of graphqlFiles) {
        const source = await fs.readFile(filePath, 'utf-8');
        const renamed = renameOutOfStockField(source);
        if (renamed !== source) {
            await fs.writeFile(filePath, renamed, 'utf-8');
            rewritten++;
            filesRewritten++;
            report.info(`Updated: ${filePath} (useGlobalOutOfStockThreshold renamed)`);
        }
        const added = await flagCurrentUserChannelsInFile(filePath).catch((e: unknown) => {
            report.warn(`Error processing ${filePath}: ${e instanceof Error ? e.message : String(e)}`);
            return 0;
        });
        if (added) {
            comments += added;
            report.info(`Updated: ${filePath} (${added} CurrentUser.channels selections flagged)`);
        }
        countTodoComments(await fs.readFile(filePath, 'utf-8'));
    }
    const addedToMapping = writeStarterMapping(projectDir, mapping, unmapped);
    if (addedToMapping.length) {
        report.warn(
            `${mapping.exists ? 'Added' : `Wrote ${UPGRADE_ENTITY_MAPPING_FILE} with`} ${addedToMapping.length} unmapped ` +
                `ChannelAware entities (${addedToMapping.join(', ')}). Set the shape of each in ${UPGRADE_ENTITY_MAPPING_FILE}, ` +
                'then run the codemod again.',
        );
    }

    if (rewritten + comments === 0) {
        report.info(
            todoComments > 0
                ? `Nothing to change. ${filesWithTodo} files still have ${todoComments} TODO comments of the v4 codemods. ${SEARCH_HINT}`
                : 'Nothing to change: no channel reads, ChannelAware entities or changed APIs found.',
        );
        return;
    }
    report.progress('Saving changes...');
    await project.save();
    report.info(`Done! ${rewritten} places rewritten across ${filesRewritten} files`);
    if (todoComments > 0) {
        report.warn(
            `${todoComments} TODO comments of the v4 codemods in ${filesWithTodo} files need a manual update, ${comments} of them new. ${SEARCH_HINT}`,
        );
    }
}

const SEARCH_HINT =
    'Search for "TODO(vendure-v4)" to find them, and for "TODO(v4-channels)" if an earlier version ran.';

export type RequestContextScopeCheck = 'ok' | 'missing' | 'unresolved';

/**
 * Checks that the project's `RequestContext` from `@vendure/core` declares `store`, `market`,
 * `storeId` and `marketId`, which the rewrites write. On an older core the rewritten code does not compile.
 */
export function checkRequestContextScopes(project: Project, projectDir: string): RequestContextScopeCheck {
    const probe = project.createSourceFile(
        path.join(projectDir, `__vendure-codemod-probe-${Date.now()}.ts`),
        "import { RequestContext } from '@vendure/core';\nexport declare const probe: RequestContext;\n",
    );
    try {
        const type = probe.getVariableDeclarationOrThrow('probe').getType();
        if (!isRequestContextType(type)) {
            return 'unresolved';
        }
        return REWRITE_ACCESSORS.every(name => type.getProperty(name)) ? 'ok' : 'missing';
    } finally {
        project.removeSourceFile(probe);
    }
}

const REWRITE_ACCESSORS = ['store', 'market', 'storeId', 'marketId'];

function warnIfRequestContextLacksScopes(project: Project, projectDir: string) {
    const check = checkRequestContextScopes(project, projectDir);
    if (check === 'missing') {
        report.warn(
            'The RequestContext of the installed @vendure/core lacks `store`, ' +
                '`market`, `storeId` or `marketId`, so the rewritten reads (ctx.store, ctx.market, ctx.storeId, ctx.marketId) ' +
                'will not compile until you upgrade to a version that has them.',
        );
    } else if (check === 'unresolved') {
        report.warn(
            'Could not resolve RequestContext from @vendure/core, so it cannot ' +
                'check that ctx.store, ctx.market, ctx.storeId and ctx.marketId exist. Only reads on a resolved RequestContext are changed.',
        );
    }
}

/**
 * Finds the channel reads in one file, applies the rewrites, then inserts the flags, so the
 * flagged positions are final.
 */
export function transformSourceFile(
    sourceFile: SourceFile,
    options: ChannelsTransformOptions = {},
): ChannelsTransformResult {
    if (!NAMES_OF_RULES.test(sourceFile.getFullText())) {
        return { rewritten: 0, flagged: 0, comments: 0, reads: [], unmapped: [] };
    }
    const reads: ChannelRead[] = [];
    const edits: TextEdit[] = [];
    const {
        entityPlan,
        flags: earlierFlags,
        handledReads,
        rewritten,
    } = applyEntityAndApiEdits(sourceFile, options.entityShapes ?? new Map());
    const flags: PlannedFlag[] = [...earlierFlags];
    const removedFlags = new Set<number>();

    for (const access of findChannelReads(sourceFile)) {
        if (handledReads.has(access.getStart())) {
            continue;
        }
        const line = access.getStartLineNumber();
        const property = access.getName() as ChannelRead['property'];
        const receiver = access.getExpression();
        if (isThisOrSuper(receiver)) {
            // The RequestContext class and its subclasses are rewritten by hand
            reads.push({ line, property, action: 'skip', detail: 'RequestContext implementation' });
            continue;
        }
        if (isCopiedIntoRequestContext(access)) {
            // new RequestContext({ channel: base.channel, ... }) copies a context
            flags.push({ position: access.getStart(), message: COPIED_CONTEXT_MESSAGE });
            reads.push({ line, property, action: 'flag', intent: 'unknown', detail: COPIED_CONTEXT_MESSAGE });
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
            for (const note of decision.notes ?? []) {
                flags.push({ position: access.getStart(), ...note });
            }
            reads.push({
                line,
                property,
                action: 'rewrite',
                intent: decision.intent,
                detail: decision.reason,
                notes: decision.notes?.map(note => note.message),
            });
        } else {
            // A query on a project entity whose shape is now known gets the message of its shape,
            // and the generic flag of an earlier run is removed
            const uninferred = new RegExp(`^(\\w+): ${UNINFERRED_SCOPE}`).exec(decision.message);
            const entityName = uninferred?.[1];
            const statement = access.getFirstAncestor(ancestor => Node.isStatement(ancestor));
            const entity = entityName
                ? mappedEntity(
                      statement
                          ?.getDescendantsOfKind(SyntaxKind.Identifier)
                          .find(identifier => identifier.getText() === entityName),
                      options.entityShapes ?? new Map(),
                  )
                : undefined;
            let message = decision.message;
            if (entity) {
                message = EntityMessages.query[entity.shape](entity.name);
                const staleFlag = [`${entityName}: ${UNINFERRED_SCOPE}`];
                for (const edit of [
                    ...removeStaleFlags(access, staleFlag),
                    ...(statement ? removeStaleFlags(statement, staleFlag) : []),
                ]) {
                    if (!removedFlags.has(edit.start)) {
                        removedFlags.add(edit.start);
                        edits.push(edit);
                    }
                }
            }
            flags.push({ position: access.getStart(), message });
            reads.push({ line, property, action: 'flag', intent: decision.intent, detail: message });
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

    edits.push(
        ...planPriceApiRenames(sourceFile, () =>
            report.info(
                `${sourceFile.getFilePath()}: renamed useGlobalOutOfStockThreshold by its name only, ` +
                    'since the type of the object is not known. Check that it is a ProductVariant field.',
            ),
        ),
        ...planApiOptionsRenames(sourceFile, line =>
            report.warn(
                `${sourceFile.getFilePath()}:${line}: apiOptions.channelTokenKey is left, since salesChannelTokenKey ` +
                    'is set too. Remove channelTokenKey: v4 does not read it.',
            ),
        ),
    );
    if (edits.length) {
        sourceFile.replaceWithText(applyEdits(sourceFile.getFullText(), edits));
    }
    const collector = new FlagCollector(sourceFile, FLAG_PREFIX, LEGACY_FLAG_PREFIXES);
    for (const { position, message } of flags) {
        const node = sourceFile.getDescendantAtPos(shiftPosition(position, edits));
        if (node) {
            collector.add(node, message);
        }
    }
    const comments = collector.apply();
    updateCoreImports(sourceFile, entityPlan.importsToAdd, entityPlan.importsToPrune);
    return {
        rewritten: rewritten + reads.filter(r => r.action === 'rewrite').length,
        flagged: earlierFlags.length + reads.filter(r => r.action === 'flag').length,
        comments,
        reads,
        unmapped: entityPlan.unmapped,
    };
}

/**
 * Applies the entity shape and API rewrites, which come before the read rules so that those see
 * the rewritten calls. Returns their flags and the handled reads at positions in the new text.
 */
function applyEntityAndApiEdits(sourceFile: SourceFile, entityShapes: Map<string, EntityShape>) {
    const entityPlan: EntityShapePlan = planEntityShapes(sourceFile, entityShapes);
    const apiPlan = planApiBreaks(sourceFile);
    const edits = [...entityPlan.edits, ...apiPlan.edits];
    const flags = [...entityPlan.flags, ...apiPlan.flags, ...planCurrentUserTemplateFlags(sourceFile)];
    if (edits.length) {
        sourceFile.replaceWithText(applyEdits(sourceFile.getFullText(), edits));
    }
    return {
        entityPlan,
        flags: flags.map(flag => ({ ...flag, position: shiftPosition(flag.position, edits) })),
        handledReads: new Set([...entityPlan.handledReads].map(position => shiftPosition(position, edits))),
        rewritten: entityPlan.rewritten + apiPlan.rewritten,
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
        // Match the names first: resolving the type of every pattern is slow
        const elements = pattern
            .getElements()
            .filter(element =>
                CHANNEL_PROPERTIES.has(element.getPropertyNameNode()?.getText() ?? element.getName()),
            );
        return elements.length && isRequestContextType(pattern.getType()) ? elements : [];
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
 * field chain it starts is written by:
 * - an assignment or a compound assignment (`=`, `+=`, `??=`, ...)
 * - `++` or `--`
 * - `delete`
 * - a destructuring assignment target
 * - the head of a `for...of` or `for...in` loop
 * - a mutating array method called on a direct channel field (`ctx.channel.x.push(...)`)
 *
 * A write is flagged, not rewritten: where the value belongs in v4 needs a decision.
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
    // ctx.channel.availableLanguageCodes.push(...): a mutating method on a direct channel field.
    // A call deeper in the chain, such as ctx.channel.defaultTaxZone.members.sort(), mutates
    // another entity and is left to the read rule.
    const methodReceiver = Node.isPropertyAccessExpression(target)
        ? unwrap(target.getExpression())
        : undefined;
    if (
        Node.isPropertyAccessExpression(target) &&
        Node.isPropertyAccessExpression(methodReceiver) &&
        unwrap(methodReceiver.getExpression()) === access &&
        MUTATING_METHODS.has(target.getName()) &&
        Node.isCallExpression(target.getParent()) &&
        (target.getParent() as CallExpression).getExpression() === target
    ) {
        return target.getExpression().getText();
    }
    const parent = target.getParent();
    const isWrite =
        (Node.isBinaryExpression(parent) &&
            parent.getLeft() === target &&
            ASSIGNMENT_OPERATORS.has(parent.getOperatorToken().getKind())) ||
        ((Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) &&
            [SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken].includes(parent.getOperatorToken())) ||
        Node.isDeleteExpression(parent) ||
        isLoopHeadTarget(target) ||
        isDestructuringTarget(target);
    return isWrite ? target.getText() : undefined;
}

/** Array methods that change the array they are called on. */
const MUTATING_METHODS = new Set([
    'push',
    'pop',
    'shift',
    'unshift',
    'splice',
    'sort',
    'reverse',
    'fill',
    'copyWithin',
]);

/** `for (ctx.channel.code of codes)` */
function isLoopHeadTarget(target: Node): boolean {
    const parent = target.getParent();
    return (
        (Node.isForOfStatement(parent) || Node.isForInStatement(parent)) && parent.getInitializer() === target
    );
}

/** `[ctx.channel.code] = codes` and `({ code: ctx.channel.code } = channel)` */
function isDestructuringTarget(target: Node): boolean {
    let node: Node = target;
    for (let parent = node.getParent(); parent; parent = node.getParent()) {
        const isPattern =
            Node.isArrayLiteralExpression(parent) ||
            Node.isObjectLiteralExpression(parent) ||
            Node.isSpreadElement(parent) ||
            Node.isSpreadAssignment(parent) ||
            (Node.isPropertyAssignment(parent) && parent.getInitializer() === node) ||
            Node.isShorthandPropertyAssignment(parent) ||
            Node.isParenthesizedExpression(parent);
        if (isPattern) {
            node = parent;
            continue;
        }
        if (Node.isBinaryExpression(parent)) {
            return (
                parent.getLeft() === node &&
                parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
                node !== target
            );
        }
        if (Node.isForOfStatement(parent) || Node.isForInStatement(parent)) {
            return parent.getInitializer() === node && node !== target;
        }
        return false;
    }
    return false;
}

/**
 * The flag of a context copied with `new RequestContext({ channel: base.channel, ... })`. The
 * default Channel no longer makes a context global, so such a copy of a global context is not
 * global, and it gets the Store of the Channel.
 */
const COPIED_CONTEXT_MESSAGE =
    'Copies a RequestContext with its Channel: the copy is no longer global, and gets the Store of the Channel. ' +
    'Use ctx.copy(), or RequestContextService.create() with the store or isGlobal: true.';

/**
 * True for the `channel` value of a core `new RequestContext({ ... })` argument, such as
 * `channel: base.channel`, also when RequestContext is imported under another name.
 */
function isCopiedIntoRequestContext(access: PropertyAccessExpression): boolean {
    const assignment = access.getParentIfKind(SyntaxKind.PropertyAssignment);
    if (!assignment || assignment.getInitializer() !== access || assignment.getName() !== access.getName()) {
        return false;
    }
    const newExpression = assignment
        .getParentIfKind(SyntaxKind.ObjectLiteralExpression)
        ?.getParentIfKind(SyntaxKind.NewExpression);
    return !!newExpression && coreSymbolName(newExpression.getExpression()) === 'RequestContext';
}
