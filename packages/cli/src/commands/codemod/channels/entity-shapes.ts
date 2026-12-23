import { UPGRADE_ENTITY_MAPPING_FILE } from '@vendure/common/lib/upgrade-steps';
import {
    CallExpression,
    ClassDeclaration,
    ExpressionWithTypeArguments,
    Node,
    PropertyAccessExpression,
    PropertyDeclaration,
    SourceFile,
    SyntaxKind,
    Type,
} from 'ts-morph';

import { coreSymbolName, getCoreSymbolName, isCoreSymbol } from '../shared/core-symbols.js';
import { TextEdit } from '../shared/text-edits.js';

import { EntityShape } from './mapping-file.js';
import {
    CHILD_ENTITIES,
    isRequestContextType,
    OWNED_ENTITIES,
    STORE_SCOPED_ENTITIES,
    UNINFERRED_SCOPE,
    unwrap,
} from './rules.js';

export interface PlannedFlag {
    position: number;
    message: string;
}

export interface EntityShapePlan {
    edits: TextEdit[];
    flags: PlannedFlag[];
    /** Names to import from `@vendure/core` once the edits are applied */
    importsToAdd: Set<string>;
    /** Names whose `@vendure/core` import goes once nothing uses them */
    importsToPrune: Set<string>;
    /** ChannelAware entities declared in the file with no shape in the mapping file */
    unmapped: string[];
    /** Entities and calls rewritten */
    rewritten: number;
    /** Start positions of `ctx.channelId` reads handled here, which the read rules skip */
    handledReads: Set<number>;
}

/** What each shape declares instead of the `channels` relation. */
const SHAPE_DECLARATIONS: Record<
    Exclude<EntityShape, 'StoreAware' | 'Child'>,
    {
        decorator: string;
        members: string[];
        imports: string[];
    }
> = {
    StoreRecord: {
        decorator: 'StoreRecordColumns',
        members: ['storeId: ID;', 'store?: Store;'],
        imports: ['StoreRecord', 'StoreRecordColumns', 'ID', 'Store'],
    },
    Owned: {
        decorator: 'OwnedColumns',
        members: [
            'ownerStoreId: ID | null;',
            'ownerStore?: Store | null;',
            'ownerSellerId: ID | null;',
            'ownerSeller?: Seller | null;',
        ],
        imports: ['Owned', 'OwnedColumns', 'ID', 'Store', 'Seller'],
    },
    PoolScoped: {
        decorator: 'PoolScopedColumns',
        members: ['poolId: ID;', 'pool?: CustomerPool;'],
        imports: ['PoolScoped', 'PoolScopedColumns', 'ID', 'CustomerPool'],
    },
};

/** The data migration helper of each shape, in `@vendure/core`. */
export const DATA_HELPERS: Record<Exclude<EntityShape, 'Child'>, string> = {
    StoreAware: 'migrateStoreAwareEntity',
    StoreRecord: 'migrateStoreRecordEntity',
    Owned: 'migrateOwnedEntity',
    PoolScoped: 'migratePoolScopedEntity',
};

const SCOPE_COLUMNS: Record<EntityShape, string> = {
    StoreAware: 'stores relation',
    StoreRecord: 'storeId',
    Owned: 'owner columns (ownerStoreId, ownerSellerId)',
    PoolScoped: 'poolId',
    Child: 'parent, which carries the scope,',
};

const SHAPE_CHOICES = 'StoreAware, StoreRecord, Owned, PoolScoped or Child';

export const EntityMessages = {
    unmapped: (name: string) =>
        `${name} implements ChannelAware, which goes with Channel in v4. Set its shape in ${UPGRADE_ENTITY_MAPPING_FILE} ` +
        `(${SHAPE_CHOICES}) and run the codemod again: it rewrites the entity and its queries.`,
    customRelation: (name: string, shape: EntityShape) =>
        `${name} is mapped to ${shape}, but its channels relation has options or a join table the codemod ` +
        'does not rewrite. Change the relation and the implements clause by hand.',
    dataMigration: (name: string, shape: Exclude<EntityShape, 'Child'>) =>
        `${name} is now ${shape}, so the generated migration drops its v3 channels join table and the ` +
        `assignments in it. Before that, copy them in the same migration with ${DATA_HELPERS[shape]}() from ` +
        '@vendure/core. See "Plugin entities scoped to Stores" in the guide to breaking API changes.',
    relationPath: (name: string, shape: EntityShape) =>
        `${name} has no channels relation in v4: ` +
        (shape === 'StoreAware'
            ? 'load or join stores instead.'
            : `filter on its ${SCOPE_COLUMNS[shape]} instead.`),
    child: (name: string) =>
        `${name} is a Child: it has no scope of its own and is visible wherever its parent is. ` +
        'Read it through its parent and drop the channel filters of its queries.',
    query: {
        StoreAware: (name: string) =>
            `${name} is StoreAware: filter on its stores relation with ctx.storeId instead of its channels relation.`,
        StoreRecord: (name: string) =>
            `${name} is a StoreRecord: filter on its storeId with ctx.storeId instead of its channels relation.`,
        Owned: (name: string) =>
            `${name} is Owned: read it with findOneOwnedBy() or findOwnedBy() and the owners the caller may ` +
            "see, such as [{ kind: 'global' }, { kind: 'store', storeId: ctx.storeId }].",
        PoolScoped: (name: string) =>
            `${name} is PoolScoped: read it with findOneInPool() or findInPool(), which read the pool of the ` +
            "context's Store. Drop the channel argument.",
        Child: (name: string) => `${name} is a Child: read it through its parent, which carries the scope.`,
    },
    coreCustomer:
        "Customer is PoolScoped: read it with findOneInPool() or findInPool(), which read the pool of the context's Store. " +
        'Drop the channel argument. Stores can share a pool: restrictToVisibleInStore() limits a query to the Customers ' +
        'which an administrator of the Store may see.',
    unclearRead: (method: string, storeMethod: string) =>
        `${method}() was removed in v4, and its replacement depends on the entity and the arguments here: ${storeMethod}() ` +
        'with a Store id for one scoped to Stores, findOneOwnedBy() or findOwnedBy() with owners for an Owned one, and ' +
        'findOneInPool() or findInPool() for a PoolScoped one.',
    assign: {
        StoreAware: (name: string) =>
            `${name} is StoreAware: assign it with StoreAssignmentService.assignToStore(ctx, entity), which ` +
            'adds the Store of the context and no default Store.',
        StoreRecord: (name: string) =>
            `${name} is a StoreRecord: set its storeId instead. Likely ctx.storeId.`,
        Owned: (name: string) =>
            `${name} is Owned: set its owner instead, ownerStoreId for a Store, ownerSellerId for a Seller, ` +
            'or neither for a global row.',
        PoolScoped: (name: string) =>
            `${name} is PoolScoped: set its poolId to the pool of the context's Store instead. Likely ctx.pool.id.`,
        Child: (name: string) => `${name} is a Child: it follows its parent, so remove the assignment.`,
    },
    assignToChannels: (name: string, shape: EntityShape) =>
        shape === 'StoreAware'
            ? `${name} is StoreAware: use StoreAssignmentService.assignToStores() or removeFromStores() with Store ids. ` +
              'The Store of a Channel has its id.'
            : `${name} is ${shape}, so it is not assigned to Stores: set its scope columns instead.`,
} as const;

interface ChannelReadMethod {
    storeMethod: string;
    /** The position of the Channel id in the arguments */
    channelArgument: number;
}

/** The TransactionalConnection reads of ChannelAware entities, and their Store equivalents. */
// A Map, so that a method such as toString() does not find Object.prototype
const CHANNEL_READS = new Map<string, ChannelReadMethod>([
    ['findOneInChannel', { storeMethod: 'findOneInStore', channelArgument: 3 }],
    ['findInChannel', { storeMethod: 'findInStore', channelArgument: 2 }],
    ['findByIdsInChannel', { storeMethod: 'findByIdsInStore', channelArgument: 3 }],
]);
const CHANNEL_ASSIGNMENTS = new Set(['assignToChannels', 'removeFromChannels']);

/**
 * Plans the rewrites of the `ChannelAware` entities of a file to the shape the mapping file gives
 * them, and of the reads and assignments of mapped entities in it. Nothing is changed: the edits
 * are positions in the current text. A relation with options or a custom join table is flagged
 * instead of rewritten.
 */
export function planEntityShapes(sourceFile: SourceFile, shapes: Map<string, EntityShape>): EntityShapePlan {
    const plan: EntityShapePlan = {
        edits: [],
        flags: [],
        importsToAdd: new Set(),
        importsToPrune: new Set(),
        unmapped: [],
        rewritten: 0,
        handledReads: new Set(),
    };
    for (const cls of sourceFile.getClasses()) {
        const implemented = findChannelAwareClause(cls);
        const name = cls.getName();
        if (!implemented || !name) {
            continue;
        }
        const shape = shapes.get(name);
        if (!shape) {
            plan.unmapped.push(name);
            plan.flags.push({ position: cls.getStart(), message: EntityMessages.unmapped(name) });
            continue;
        }
        planEntity(cls, name, shape, implemented, plan);
    }
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        planCall(call, shapes, plan);
    }
    planRelationPaths(sourceFile, shapes, plan);
    plan.edits = dedupeEdits(plan.edits);
    return plan;
}

/** Drops repeated edits of one range, such as one stale flag found from two nodes on its line. */
function dedupeEdits(edits: TextEdit[]): TextEdit[] {
    const seen = new Set<string>();
    return edits.filter(edit => {
        const key = `${edit.start}:${edit.end}:${edit.text}`;
        return seen.has(key) ? false : (seen.add(key), true);
    });
}

/**
 * Flags the relation paths that name the removed `channels` relation of a mapped entity, such as
 * `relations: ['channels']` or `.leftJoin('brand.channels', 'channel')`, in a statement that names
 * exactly one mapped entity.
 */
function planRelationPaths(sourceFile: SourceFile, shapes: Map<string, EntityShape>, plan: EntityShapePlan) {
    const paths = [
        ...sourceFile.getDescendantsOfKind(SyntaxKind.StringLiteral),
        ...sourceFile.getDescendantsOfKind(SyntaxKind.NoSubstitutionTemplateLiteral),
    ].filter(literal => /^(\w+\.)?channels$/.test(literal.getLiteralText()));
    const relationKeys = sourceFile
        .getDescendantsOfKind(SyntaxKind.PropertyAssignment)
        .filter(property => property.getName() === 'channels' && isInRelationsOption(property));
    for (const node of [...paths, ...relationKeys]) {
        const statement = node.getFirstAncestor(ancestor => Node.isStatement(ancestor));
        const entities = new Map<string, EntityShape>();
        for (const identifier of statement?.getDescendantsOfKind(SyntaxKind.Identifier) ?? []) {
            const entity = mappedEntity(identifier, shapes);
            if (entity) {
                entities.set(entity.name, entity.shape);
            }
        }
        if (entities.size !== 1) {
            continue;
        }
        const [[name, shape]] = entities;
        plan.flags.push({ position: node.getStart(), message: EntityMessages.relationPath(name, shape) });
    }
}

function isInRelationsOption(property: Node): boolean {
    const relations = property.getParent()?.getParent();
    return Node.isPropertyAssignment(relations) && relations.getName() === 'relations';
}

function findChannelAwareClause(cls: ClassDeclaration): ExpressionWithTypeArguments | undefined {
    return cls
        .getImplements()
        .find(
            type => type.getExpression().getText() === 'ChannelAware' && isCoreSymbol(type.getExpression()),
        );
}

function planEntity(
    cls: ClassDeclaration,
    name: string,
    shape: EntityShape,
    implemented: ExpressionWithTypeArguments,
    plan: EntityShapePlan,
) {
    const relation = cls.getInstanceProperty('channels');
    if (!relation || !Node.isPropertyDeclaration(relation) || !isPlainChannelRelation(relation)) {
        plan.edits.push(...removeStaleFlags(cls, [EntityMessages.unmapped(name)]));
        plan.flags.push({ position: cls.getStart(), message: EntityMessages.customRelation(name, shape) });
        return;
    }
    plan.rewritten++;
    plan.edits.push(...removeStaleFlags(cls, [EntityMessages.unmapped(name)]));
    if (shape !== 'Child') {
        plan.flags.push({ position: cls.getStart(), message: EntityMessages.dataMigration(name, shape) });
    }
    plan.importsToPrune.add('ChannelAware');
    plan.importsToPrune.add('Channel');
    if (shape === 'Child') {
        plan.edits.push(removeImplemented(cls, implemented));
        plan.edits.push({ start: relation.getPos(), end: relation.getEnd(), text: '' });
        plan.flags.push({ position: cls.getStart(), message: EntityMessages.child(name) });
        return;
    }
    const alreadyImplemented = cls.getImplements().some(type => type.getText() === shape);
    plan.edits.push(
        alreadyImplemented
            ? removeImplemented(cls, implemented)
            : { start: implemented.getStart(), end: implemented.getEnd(), text: shape },
    );
    if (shape === 'StoreAware') {
        plan.importsToAdd.add('StoreAware').add('Store');
        const target = relation.getDecoratorOrThrow('ManyToMany').getArguments()[0];
        const channelIdentifier = target
            .getDescendantsOfKind(SyntaxKind.Identifier)
            .find(identifier => identifier.getText() === 'Channel');
        if (channelIdentifier) {
            plan.edits.push(rename(channelIdentifier, 'Store'));
        }
        plan.edits.push(rename(relation.getNameNode(), 'stores'));
        const typeNode = relation.getTypeNode();
        if (typeNode) {
            plan.edits.push(rename(typeNode, 'Store[]'));
        }
        return;
    }
    const declaration = SHAPE_DECLARATIONS[shape];
    declaration.imports.forEach(item => plan.importsToAdd.add(item));
    const memberIndent = indentOf(relation);
    plan.edits.push({
        start: relation.getStart(true),
        end: relation.getEnd(),
        text: declaration.members.join(`\n\n${memberIndent}`),
    });
    if (!cls.getDecorator(declaration.decorator)) {
        plan.edits.push({
            start: cls.getStart(),
            end: cls.getStart(),
            text: `@${declaration.decorator}()\n${indentOf(cls)}`,
        });
    }
}

/**
 * True for `@ManyToMany(() => Channel)` with a plain `@JoinTable()` and the type `Channel[]`: the
 * relation the codemod can rewrite without losing an option.
 */
function isPlainChannelRelation(relation: PropertyDeclaration): boolean {
    const decorators = relation.getDecorators();
    const names = decorators.map(decorator => decorator.getName()).sort((a, b) => a.localeCompare(b));
    if (names.join(',') !== 'JoinTable,ManyToMany') {
        return false;
    }
    const manyToMany = relation.getDecoratorOrThrow('ManyToMany').getArguments();
    const joinTable = relation.getDecoratorOrThrow('JoinTable').getArguments();
    const target = manyToMany[0];
    const isChannelTarget =
        manyToMany.length === 1 && Node.isArrowFunction(target) && target.getBody().getText() === 'Channel';
    return isChannelTarget && joinTable.length === 0 && relation.getTypeNode()?.getText() === 'Channel[]';
}

function removeImplemented(cls: ClassDeclaration, implemented: ExpressionWithTypeArguments): TextEdit {
    const clause = cls
        .getHeritageClauses()
        .find(heritage => heritage.getToken() === SyntaxKind.ImplementsKeyword);
    const types = clause?.getTypeNodes() ?? [];
    const index = types.indexOf(implemented);
    if (!clause || types.length === 1) {
        // The leading trivia holds the space before `implements`
        return { start: (clause ?? implemented).getPos(), end: (clause ?? implemented).getEnd(), text: '' };
    }
    return index < types.length - 1
        ? { start: implemented.getStart(), end: types[index + 1].getStart(), text: '' }
        : { start: types[index - 1].getEnd(), end: implemented.getEnd(), text: '' };
}

function planCall(call: CallExpression, shapes: Map<string, EntityShape>, plan: EntityShapePlan) {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) {
        return;
    }
    // Match the name first: the types of every call in a large project do not fit in memory
    const method = callee.getName();
    const read = CHANNEL_READS.get(method);
    if (!read && method !== 'assignToCurrentChannel' && !CHANNEL_ASSIGNMENTS.has(method)) {
        return;
    }
    const receiverType = getCoreSymbolName(callee.getExpression().getType());
    if (read && receiverType === 'TransactionalConnection') {
        const entity = mappedEntity(call.getArguments()[1], shapes);
        if (!entity) {
            planCoreRead(call, method, read, plan);
            return;
        }
        const channelArgument = call.getArguments()[read.channelArgument];
        const storeIdEdit = channelArgument && planContextStoreId(channelArgument);
        if (storeIdEdit) {
            markReadsHandled(channelArgument, plan);
        }
        // The read rules flagged the channel argument on an earlier run, above the call or, in a
        // call over several lines, above the argument
        const staleFlag = [`${call.getArguments()[1].getText()}: ${UNINFERRED_SCOPE}`];
        plan.edits.push(...removeStaleFlags(call, staleFlag));
        if (channelArgument) {
            plan.edits.push(...removeStaleFlags(channelArgument, staleFlag));
        }
        if (entity.shape === 'StoreAware' || entity.shape === 'StoreRecord') {
            plan.rewritten++;
            plan.edits.push(rename(callee.getNameNode(), read.storeMethod));
            if (storeIdEdit) {
                plan.edits.push(storeIdEdit);
            }
            return;
        }
        plan.flags.push({
            position: call.getStart(),
            message: EntityMessages.query[entity.shape](entity.name),
        });
        return;
    }
    if (receiverType !== 'ChannelService') {
        return;
    }
    if (method === 'assignToCurrentChannel') {
        const argument = call.getArguments()[0];
        const entity = argument && findMappedEntity(argument.getType(), shapes);
        if (entity) {
            plan.flags.push({
                position: call.getStart(),
                message: EntityMessages.assign[entity.shape](entity.name),
            });
        }
    } else if (CHANNEL_ASSIGNMENTS.has(method)) {
        const entity = mappedEntity(call.getArguments()[1], shapes);
        if (entity) {
            plan.flags.push({
                position: call.getStart(),
                message: EntityMessages.assignToChannels(entity.name, entity.shape),
            });
        }
    }
}

interface MappedEntity {
    name: string;
    shape: EntityShape;
}

/** The mapped project entity a class argument such as `Brand` names, or a child entity class extends. */
export function mappedEntity(
    argument: Node | undefined,
    shapes: Map<string, EntityShape>,
): MappedEntity | undefined {
    // Entity classes only: the type of a variable costs memory
    if (!argument || !Node.isIdentifier(argument) || !shapes.size || !/^[A-Z]/.test(argument.getText())) {
        return undefined;
    }
    if (isCoreSymbol(argument)) {
        return undefined;
    }
    const shape = shapes.get(argument.getText());
    if (shape) {
        return { name: argument.getText(), shape };
    }
    const [constructor] = argument.getType().getConstructSignatures();
    return constructor && findMappedEntity(constructor.getReturnType(), shapes);
}

/**
 * The mapped project entity of an entity value, such as `brand: Brand`. A child entity class
 * (`@ChildEntity()`) has the shape of the nearest class it extends which is in the mapping file. The
 * members of a union must have the same one.
 */
function findMappedEntity(type: Type, shapes: Map<string, EntityShape>, depth = 0): MappedEntity | undefined {
    const value = type.getNonNullableType();
    if (depth > 10 || getCoreSymbolName(value)) {
        return undefined;
    }
    if (value.isUnion()) {
        const [first, ...others] = value
            .getUnionTypes()
            .map(member => findMappedEntity(member, shapes, depth + 1));
        return others.every(other => other?.name === first?.name) ? first : undefined;
    }
    const constraint = value.isTypeParameter() ? value.getConstraint() : undefined;
    if (constraint) {
        return findMappedEntity(constraint, shapes, depth + 1);
    }
    const name = value.getSymbol()?.getName();
    const shape = name ? shapes.get(name) : undefined;
    if (name && shape) {
        return { name, shape };
    }
    for (const base of value.getBaseTypes()) {
        const entity = findMappedEntity(base, shapes, depth + 1);
        if (entity) {
            return entity;
        }
    }
    return undefined;
}

/**
 * Plans a channel read of an entity which is not in the mapping file. A core entity has a fixed
 * scope in v4: the Store reads throw for one which is not scoped to Stores, so such a read is
 * flagged. A project entity is flagged by the read rules, and by its class, until it is mapped.
 */
function planCoreRead(call: CallExpression, method: string, read: ChannelReadMethod, plan: EntityShapePlan) {
    const args = call.getArguments();
    const entity = args[1];
    const channelArgument = args[read.channelArgument];
    const name = entity && isCoreSymbol(entity) ? coreSymbolName(entity) : undefined;
    if (!name && Node.isIdentifier(entity) && /^[A-Z]/.test(entity.getText())) {
        return;
    }
    const storeIdEdit = channelArgument && planContextStoreId(channelArgument);
    const readsContext = !!channelArgument && markReadsHandled(channelArgument, plan);
    const areArgumentsClear =
        !!channelArgument && !args.some(arg => Node.isSpreadElement(arg)) && (!!storeIdEdit || !readsContext);
    if (name && STORE_SCOPED_ENTITIES.has(name) && areArgumentsClear) {
        plan.rewritten++;
        plan.edits.push(
            rename((call.getExpression() as PropertyAccessExpression).getNameNode(), read.storeMethod),
            ...(storeIdEdit ? [storeIdEdit] : []),
        );
        return;
    }
    plan.flags.push({ position: call.getStart(), message: coreReadMessage(name, method, read.storeMethod) });
}

function coreReadMessage(name: string | undefined, method: string, storeMethod: string): string {
    if (name && !STORE_SCOPED_ENTITIES.has(name)) {
        if (name === 'Customer') {
            return EntityMessages.coreCustomer;
        }
        if (name === 'CustomerGroup') {
            return EntityMessages.query.PoolScoped(name);
        }
        if (CHILD_ENTITIES.has(name)) {
            return EntityMessages.query.Child(name);
        }
        if (OWNED_ENTITIES.has(name) || name === 'PaymentMethod' || name === 'Role') {
            return EntityMessages.query.Owned(name);
        }
    }
    return EntityMessages.unclearRead(method, storeMethod);
}

/** Keeps the read rules from the channel reads in the argument. Returns true if there are any. */
function markReadsHandled(argument: Node, plan: EntityShapePlan): boolean {
    const reads = [argument, ...argument.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)].filter(
        node =>
            Node.isPropertyAccessExpression(node) &&
            (node.getName() === 'channel' || node.getName() === 'channelId') &&
            isRequestContextType(node.getExpression().getType()),
    );
    reads.forEach(node => plan.handledReads.add(node.getStart()));
    return reads.length > 0;
}

/**
 * The edit which turns an argument that is `ctx.channelId` or `ctx.channel.id` into `ctx.storeId`,
 * past `!`, `(...)` and `as`. Undefined for any other argument, and for `ctx.channel?.id`, since
 * `ctx.storeId` throws where that is undefined.
 */
function planContextStoreId(argument: Node): TextEdit | undefined {
    let value = unwrap(argument);
    while (Node.isAsExpression(value)) {
        value = unwrap(value.getExpression());
    }
    if (!Node.isPropertyAccessExpression(value)) {
        return undefined;
    }
    if (value.getName() === 'channelId' && isRequestContextType(value.getExpression().getType())) {
        return rename(value.getNameNode(), 'storeId');
    }
    const channel = unwrap(value.getExpression());
    return value.getName() === 'id' &&
        !value.hasQuestionDotToken() &&
        Node.isPropertyAccessExpression(channel) &&
        channel.getName() === 'channel' &&
        isRequestContextType(channel.getExpression().getType())
        ? { start: channel.getNameNode().getStart(), end: value.getEnd(), text: 'storeId' }
        : undefined;
}

const STALE_FLAG_PREFIX = /^\/\/ TODO\((vendure-v4|v4-channels)\): /;

/**
 * Removes the comment lines directly above the node's line that an earlier run wrote with one
 * of the messages, which no longer apply once the node is rewritten. A message matches by its
 * start, so a hint added after it does not matter.
 */
export function removeStaleFlags(node: Node, messages: string[]): TextEdit[] {
    const text = node.getSourceFile().getFullText();
    const edits: TextEdit[] = [];
    let lineStart = text.lastIndexOf('\n', node.getStart() - 1) + 1;
    while (lineStart > 0) {
        const previousStart = text.lastIndexOf('\n', lineStart - 2) + 1;
        const line = text.slice(previousStart, lineStart - 1).trim();
        if (!line.startsWith('//')) {
            break;
        }
        const message = line.replace(STALE_FLAG_PREFIX, '');
        if (message !== line && messages.some(stale => message.startsWith(stale))) {
            edits.push({ start: previousStart, end: lineStart, text: '' });
        }
        lineStart = previousStart;
    }
    return edits;
}

function rename(node: Node, text: string): TextEdit {
    return { start: node.getStart(), end: node.getEnd(), text };
}

function indentOf(node: Node): string {
    const text = node.getSourceFile().getFullText();
    const lineStart = text.lastIndexOf('\n', node.getStart() - 1) + 1;
    return /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? '';
}

/**
 * Adds the names a rewrite uses to the `@vendure/core` import, unless the file already imports or
 * declares them, and removes the names in `prune` that nothing uses any more.
 */
export function updateCoreImports(sourceFile: SourceFile, add: Set<string>, prune: Set<string>) {
    if (!add.size && !prune.size) {
        return;
    }
    const imported = new Set(
        sourceFile
            .getImportDeclarations()
            .flatMap(declaration => declaration.getNamedImports())
            .map(specifier => specifier.getAliasNode()?.getText() ?? specifier.getName()),
    );
    const declared = (name: string) =>
        !!sourceFile.getClass(name) || !!sourceFile.getInterface(name) || !!sourceFile.getTypeAlias(name);
    const missing = [...add]
        .filter(name => !imported.has(name) && !declared(name))
        .sort((a, b) => a.localeCompare(b));
    const coreImports = sourceFile
        .getImportDeclarations()
        .filter(declaration => declaration.getModuleSpecifierValue() === '@vendure/core');
    // The added names include values such as decorators, which an `import type` cannot hold
    let core = coreImports.find(declaration => !declaration.isTypeOnly());
    if (missing.length) {
        if (core) {
            core.addNamedImports(missing);
        } else {
            core = sourceFile.addImportDeclaration({
                moduleSpecifier: '@vendure/core',
                namedImports: missing,
            });
            coreImports.push(core);
        }
    }
    for (const name of prune) {
        const used = sourceFile
            .getDescendantsOfKind(SyntaxKind.Identifier)
            .some(
                identifier =>
                    identifier.getText() === name && !Node.isImportSpecifier(identifier.getParent()),
            );
        if (used || add.has(name)) {
            continue;
        }
        for (const declaration of coreImports) {
            declaration
                .getNamedImports()
                .find(item => item.getName() === name && !item.getAliasNode())
                ?.remove();
        }
    }
    for (const declaration of coreImports) {
        if (
            !declaration.getNamedImports().length &&
            !declaration.getDefaultImport() &&
            !declaration.getNamespaceImport()
        ) {
            declaration.remove();
        }
    }
}
