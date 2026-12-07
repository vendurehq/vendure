import {
    CallExpression,
    ClassDeclaration,
    ExpressionWithTypeArguments,
    Node,
    PropertyDeclaration,
    SourceFile,
    SyntaxKind,
} from 'ts-morph';

import { getCoreSymbolName, isCoreSymbol } from '../shared/core-symbols.js';

import { EntityShape, MAPPING_FILE_NAME } from './mapping-file.js';
import { isRequestContextType, TextEdit, UNINFERRED_SCOPE, unwrap } from './rules.js';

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
        decorator: 'OwnerColumns',
        members: [
            'ownerStoreId: ID | null;',
            'ownerStore?: Store | null;',
            'ownerSellerId: ID | null;',
            'ownerSeller?: Seller | null;',
        ],
        imports: ['Owned', 'OwnerColumns', 'ID', 'Store', 'Seller'],
    },
    PoolScoped: {
        decorator: 'PoolScopedColumn',
        members: ['poolId: ID;', 'pool?: CustomerPool;'],
        imports: ['PoolScoped', 'PoolScopedColumn', 'ID', 'CustomerPool'],
    },
};

const SHAPE_CHOICES = 'StoreAware, StoreRecord, Owned, PoolScoped or Child';

export const EntityMessages = {
    unmapped: (name: string) =>
        `${name} implements ChannelAware, which goes with Channel in v4. Set its shape in ${MAPPING_FILE_NAME} ` +
        `(${SHAPE_CHOICES}) and run the codemod again: it rewrites the entity and its queries.`,
    customRelation: (name: string, shape: EntityShape) =>
        `${name} is mapped to ${shape}, but its channels relation has options or a join table the codemod ` +
        'does not rewrite. Change the relation and the implements clause by hand.',
    child: (name: string) =>
        `${name} is a Child: it has no scope of its own and is visible wherever its parent is. ` +
        'Read it through its parent and drop the channel filters of its queries.',
    query: {
        Owned: (name: string) =>
            `${name} is Owned: read it with findOneOwnedBy() or findOwnedBy() and the owners the caller may ` +
            "see, such as [{ kind: 'global' }, { kind: 'store', storeId: ctx.storeId }].",
        PoolScoped: (name: string) =>
            `${name} is PoolScoped: read it with findOneInPool() or findInPool(), which read the pool of the ` +
            "context's Store. Drop the channel argument.",
        Child: (name: string) => `${name} is a Child: read it through its parent, which carries the scope.`,
    },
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

/** The TransactionalConnection reads of ChannelAware entities, and their Store equivalents. */
// A Map, so that a method such as toString() does not find Object.prototype
const CHANNEL_READS = new Map<string, { storeMethod: string; channelArgument: number }>([
    ['findOneInChannel', { storeMethod: 'findOneInStore', channelArgument: 3 }],
    ['findInChannel', { storeMethod: 'findInStore', channelArgument: 2 }],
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
    return plan;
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
        plan.flags.push({ position: cls.getStart(), message: EntityMessages.customRelation(name, shape) });
        return;
    }
    plan.rewritten++;
    plan.edits.push(...removeStaleFlags(cls, [EntityMessages.unmapped(name)]));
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
    const names = decorators.map(decorator => decorator.getName()).sort();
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
    const method = callee.getName();
    const receiverType = getCoreSymbolName(callee.getExpression().getType());
    const read = CHANNEL_READS.get(method);
    if (read && receiverType === 'TransactionalConnection') {
        const entity = mappedEntity(call.getArguments()[1], shapes);
        if (!entity) {
            return;
        }
        const channelArgument = call.getArguments()[read.channelArgument];
        const contextRead = channelArgument && asContextChannelId(channelArgument);
        if (contextRead) {
            plan.handledReads.add(contextRead.getStart());
        }
        if (entity.shape === 'StoreAware' || entity.shape === 'StoreRecord') {
            plan.rewritten++;
            plan.edits.push(...removeStaleFlags(call, [`${entity.name}: ${UNINFERRED_SCOPE}`]));
            plan.edits.push(rename(callee.getNameNode(), read.storeMethod));
            if (contextRead) {
                plan.edits.push(rename(contextRead.getNameNode(), 'storeId'));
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
        const name = argument && getProjectClassName(argument);
        const shape = name ? shapes.get(name) : undefined;
        if (name && shape) {
            plan.flags.push({ position: call.getStart(), message: EntityMessages.assign[shape](name) });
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

/** The mapped project entity a class argument such as `Brand` names. */
function mappedEntity(
    argument: Node | undefined,
    shapes: Map<string, EntityShape>,
): { name: string; shape: EntityShape } | undefined {
    if (!argument || !Node.isIdentifier(argument) || isCoreSymbol(argument)) {
        return undefined;
    }
    const shape = shapes.get(argument.getText());
    return shape ? { name: argument.getText(), shape } : undefined;
}

/** The name of the project class of an entity value, such as `brand: Brand`. */
function getProjectClassName(node: Node): string | undefined {
    const symbol = node.getType().getSymbol();
    if (!symbol || getCoreSymbolName(node.getType())) {
        return undefined;
    }
    return symbol.getName();
}

function asContextChannelId(node: Node) {
    const read = unwrap(node);
    if (
        Node.isPropertyAccessExpression(read) &&
        read.getName() === 'channelId' &&
        isRequestContextType(read.getExpression().getType())
    ) {
        return read;
    }
    return undefined;
}

const STALE_FLAG_PREFIX = /^\/\/ TODO\((vendure-v4|v4-channels)\): /;

/**
 * Removes the comment lines directly above the node's line that an earlier run wrote with one
 * of the messages, which no longer apply once the node is rewritten. A message matches by its
 * start, so a hint added after it does not matter.
 */
function removeStaleFlags(node: Node, messages: string[]): TextEdit[] {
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
    const missing = [...add].filter(name => !imported.has(name) && !declared(name)).sort();
    let core = sourceFile.getImportDeclaration(
        declaration => declaration.getModuleSpecifierValue() === '@vendure/core',
    );
    if (missing.length) {
        if (core) {
            core.addNamedImports(missing);
        } else {
            core = sourceFile.addImportDeclaration({
                moduleSpecifier: '@vendure/core',
                namedImports: missing,
            });
        }
    }
    if (!core) {
        return;
    }
    for (const name of prune) {
        const specifier = core
            .getNamedImports()
            .find(item => item.getName() === name && !item.getAliasNode());
        const used = sourceFile
            .getDescendantsOfKind(SyntaxKind.Identifier)
            .some(
                identifier =>
                    identifier.getText() === name && !Node.isImportSpecifier(identifier.getParent()),
            );
        if (specifier && !used && !add.has(name)) {
            specifier.remove();
        }
    }
    if (!core.getNamedImports().length && !core.getDefaultImport() && !core.getNamespaceImport()) {
        core.remove();
    }
}
