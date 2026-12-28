import { CallExpression, Node, PropertyAccessExpression, SourceFile, SyntaxKind, Type } from 'ts-morph';

import {
    coreSymbolName,
    getCoreSymbolName,
    isCoreSymbol,
    isDeclaredInVendure,
} from '../shared/core-symbols.js';
import { findGraphqlTemplates } from '../shared/graphql-templates.js';
import { TextEdit } from '../shared/text-edits.js';

import { PlannedFlag } from './entity-shapes.js';
import {
    CHANNEL_ID_OPTION_METHODS,
    CHANNEL_PERMISSION_CHECKS,
    channelIdOptionMessage,
    CONTEXT_PERMISSION_CHECKS,
    findContextChannelReads,
    isCoreCallee,
    isRequestContextType,
    rewriteRoleServiceCheck,
    STORE_ENTITIES,
    STORE_SCOPED_ENTITIES,
    storeTarget,
} from './rules.js';

export const ApiMessages = {
    channelIdOption:
        'The channelId option was removed in v4: pass storeId for an entity scoped to Stores, or owners for ' +
        'an Owned one. For any other, drop the option and check the scope of the read.',
    permissionTarget: (text: string) =>
        `${text} was a Channel id. It is now the id of a Store, since the Store of a Channel has its id. ` +
        "For a Seller, pass { kind: 'seller', sellerId } instead.",
    unknownPermissionTarget:
        "The permission target is an EntityOwner in v4: pass { kind: 'store', storeId }, " +
        "{ kind: 'seller', sellerId } or { kind: 'global' }.",
    currentUserChannels:
        'CurrentUser.channels was removed in v4. Use scopes, which lists global, stores { storeId permissions } ' +
        'and sellers { sellerId permissions }.',
    splitOrderChannelId:
        'SplitOrderContents.channelId is replaced by sellerId, the Seller of the seller Order. ' +
        'The seller Order belongs to the Store and Market of the aggregate Order.',
    setOrderLineSellerChannel:
        'OrderSellerStrategy.setOrderLineSellerChannel() was removed in v4: the customer chooses the Seller ' +
        'of a line (the sellerId of addItemToOrder), and the line records it in OrderLine.sellerId.',
    externalAuthRoles:
        'createAdministratorAndUser() grants each of roles at the scope of the request in v4: ' +
        'globally in a global context, in its Store otherwise. To choose the scope, pass ' +
        'roleAssignments: [{ role, scope }].',
    channelOrToken:
        'The channelOrToken of RequestContextService.create() was removed in v4. Pass a SalesChannel token as ' +
        'salesChannelToken, or the Store (or its id) as store.',
    sessionCacheStrategy:
        'A SessionCacheStrategy must store the whole CachedSession: v4 adds user.globalPermissions, ' +
        'storePermissions, sellerPermissions and customerPoolId, and impersonatingAdministratorId and ' +
        'impersonationStoreId on the session.',
    staticDeserialize:
        'The static deserialize() of a RequestContext gives a Store and a Market with only their ids and settings in v4, ' +
        'so code which prices a ProductVariant or an Order with it fails with error.no-active-tax-zone. Inject the ' +
        'RequestContextService, and await RequestContextService.deserialize() instead.',
} as const;

export interface ApiBreakPlan {
    edits: TextEdit[];
    flags: PlannedFlag[];
    rewritten: number;
}

/**
 * Plans the rewrites and flags of the role and permission APIs v4 changed, which a read of
 * `ctx.channel` does not reach:
 * - a plain id as the target of `ctx.userHasPermissions()` or `userHasAllPermissions()`, or of the
 *   `RoleService.userHas*OnChannel()` checks, becomes `{ kind: 'store', storeId }`, and the
 *   RoleService checks become `userHasPermissionsFresh()` or `userHasAllPermissionsFresh()`. It is
 *   flagged unless the id is clearly a Store's;
 * - `CurrentUser.channels`, `SplitOrderContents.channelId`, `setOrderLineSellerChannel()`, the
 *   `roles` of `createAdministratorAndUser()` and `implements SessionCacheStrategy` are flagged;
 * - the `channelId` option of `getEntityOrThrow()` and `ListQueryBuilder.build()` becomes `storeId`, or
 *   is flagged for an entity which is not scoped to Stores;
 * - the static `RequestContext.deserialize()` becomes `RequestContextService.deserialize()` where the
 *   service and `await` are available, and is flagged elsewhere.
 *
 * A target or an option that reads `ctx.channel` or `ctx.channelId` is left to the read rules.
 */
export function planApiBreaks(sourceFile: SourceFile): ApiBreakPlan {
    const plan: ApiBreakPlan = { edits: [], flags: [], rewritten: 0 };
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        planPermissionCheck(call, plan);
        planChannelIdOption(call, plan);
        flagExternalAuthRoles(call, plan);
        planRequestContextCreate(call, plan);
    }
    for (const access of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        // Match the name first: the types of every expression in a large project do not fit in memory
        const name = access.getName();
        const receiver = access.getExpression();
        if (name === 'channels' && isVendureType(receiver.getType(), 'CurrentUser')) {
            plan.flags.push({ position: access.getStart(), message: ApiMessages.currentUserChannels });
        } else if (name === 'channelId' && isVendureType(receiver.getType(), 'SplitOrderContents')) {
            plan.flags.push({ position: access.getStart(), message: ApiMessages.splitOrderChannelId });
        } else if (name === 'setOrderLineSellerChannel') {
            plan.flags.push({ position: access.getStart(), message: ApiMessages.setOrderLineSellerChannel });
        } else if (name === 'deserialize') {
            planStaticDeserialize(access, plan);
        }
    }
    for (const literal of sourceFile.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
        const channelId = literal.getProperty('channelId');
        const contextual = channelId ? literal.getContextualType() : undefined;
        if (channelId && contextual && isVendureType(contextual, 'SplitOrderContents')) {
            plan.flags.push({ position: channelId.getStart(), message: ApiMessages.splitOrderChannelId });
        }
    }
    for (const cls of sourceFile.getClasses()) {
        const method = cls.getMethod('setOrderLineSellerChannel');
        if (method) {
            plan.flags.push({ position: method.getStart(), message: ApiMessages.setOrderLineSellerChannel });
        }
        const sessionCache = cls
            .getImplements()
            .find(
                type =>
                    type.getExpression().getText() === 'SessionCacheStrategy' &&
                    isCoreSymbol(type.getExpression()),
            );
        if (sessionCache) {
            plan.flags.push({ position: cls.getStart(), message: ApiMessages.sessionCacheStrategy });
        }
    }
    return plan;
}

const DESERIALIZED_CONTEXTS = new Set(['RequestContext', 'MutableRequestContext']);

function planStaticDeserialize(access: PropertyAccessExpression, plan: ApiBreakPlan) {
    const contextClass = access.getExpression();
    const className = coreSymbolName(contextClass);
    if (!className || !DESERIALIZED_CONTEXTS.has(className)) {
        return;
    }
    const call = access.getParentIfKind(SyntaxKind.CallExpression);
    const serialized = call?.getArguments()[0];
    const service = call && serialized ? findAwaitableContextService(call) : undefined;
    if (!call || !serialized || !service || call.getExpression() !== access) {
        plan.flags.push({ position: access.getStart(), message: ApiMessages.staticDeserialize });
        return;
    }
    const parent = call.getParent();
    const isAwaited = Node.isAwaitExpression(parent);
    const isReceiver =
        (Node.isPropertyAccessExpression(parent) ||
            Node.isElementAccessExpression(parent) ||
            Node.isNonNullExpression(parent)) &&
        parent.getExpression() === call;
    plan.rewritten++;
    plan.edits.push({
        start: access.getStart(),
        end: access.getEnd(),
        text: `${isReceiver ? '(' : ''}${isAwaited ? '' : 'await '}this.${service}.deserialize`,
    });
    if (className !== 'RequestContext') {
        const end = serialized.getEnd();
        plan.edits.push({ start: end, end, text: `, ${contextClass.getText()}` });
    }
    if (isReceiver) {
        plan.edits.push({ start: call.getEnd(), end: call.getEnd(), text: ')' });
    }
}

/**
 * The property of the enclosing class which holds the RequestContextService, when the call may
 * `await` it: the innermost function is async, and its `this` is the instance of the class.
 */
function findAwaitableContextService(call: CallExpression): string | undefined {
    const isFunction = (node: Node) =>
        Node.isFunctionLikeDeclaration(node) || Node.isFunctionExpression(node);
    const fn = call.getFirstAncestor(isFunction);
    if (
        !fn ||
        !(Node.isArrowFunction(fn) || Node.isMethodDeclaration(fn)) ||
        !fn.isAsync() ||
        !fn.getBody()?.containsRange(call.getPos(), call.getEnd())
    ) {
        return undefined;
    }
    // Arrow functions take `this` from around them, up to a member of the class
    const member = [fn, ...fn.getAncestors()].find(
        node => (isFunction(node) && !Node.isArrowFunction(node)) || Node.isPropertyDeclaration(node),
    );
    const cls = member?.getParent();
    if (
        !cls ||
        !(Node.isClassDeclaration(cls) || Node.isClassExpression(cls)) ||
        (Node.isStaticable(member) && member.isStatic())
    ) {
        return undefined;
    }
    const injected = cls
        .getConstructors()
        .flatMap(constructor => constructor.getParameters())
        .filter(parameter => parameter.isParameterProperty());
    return [...injected, ...cls.getInstanceProperties()]
        .find(
            property =>
                (Node.isParameterDeclaration(property) || Node.isPropertyDeclaration(property)) &&
                !property.hasQuestionToken() &&
                getCoreSymbolName(property.getType()) === 'RequestContextService',
        )
        ?.getName();
}

function planPermissionCheck(call: CallExpression, plan: ApiBreakPlan) {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) {
        return;
    }
    const method = callee.getName();
    if (!CHANNEL_PERMISSION_CHECKS.test(method) && !CONTEXT_PERMISSION_CHECKS.has(method)) {
        return;
    }
    const receiverType = callee.getExpression().getType();
    const isRoleServiceCheck =
        CHANNEL_PERMISSION_CHECKS.test(method) && getCoreSymbolName(receiverType) === 'RoleService';
    const isContextCheck = CONTEXT_PERMISSION_CHECKS.has(method) && isRequestContextType(receiverType);
    const target = call.getArguments()[1];
    if ((!isRoleServiceCheck && !isContextCheck) || !target || findContextChannelReads(target).length) {
        return;
    }
    const kind = isRoleServiceCheck ? 'id' : getTargetKind(target.getType());
    if (kind === 'other') {
        return;
    }
    if (kind === 'unknown') {
        plan.flags.push({ position: target.getStart(), message: ApiMessages.unknownPermissionTarget });
        return;
    }
    plan.rewritten++;
    const text = target.getText();
    plan.edits.push(
        ...(isRoleServiceCheck
            ? rewriteRoleServiceCheck(call, method, text)
            : [{ start: target.getStart(), end: target.getEnd(), text: storeTarget(text) }]),
    );
    if (!/store(Id|\??!?\.id)$/i.test(text)) {
        plan.flags.push({ position: target.getStart(), message: ApiMessages.permissionTarget(text) });
    }
}

/**
 * `id` for a plain id (a string or a number), `other` for a target that is already a scope or
 * `'global'`, `unknown` when the type does not say.
 */
function getTargetKind(type: Type): 'id' | 'other' | 'unknown' {
    if (type.isAny() || type.isUnknown()) {
        return 'unknown';
    }
    const members = type.isUnion() ? type.getUnionTypes() : [type];
    const isId = (member: Type) =>
        member.isNumber() ||
        member.isNumberLiteral() ||
        member.isString() ||
        (member.isStringLiteral() && member.getLiteralValue() !== 'global');
    const plain = members.filter(member => !member.isUndefined() && !member.isNull());
    if (plain.length && plain.every(isId)) {
        return 'id';
    }
    return plain.some(isId) ? 'unknown' : 'other';
}

/**
 * The `channelId` option of `getEntityOrThrow()` and `ListQueryBuilder.build()`, which v4 names
 * `storeId`. The Store of a Channel has its id, so the value stays. The option is flagged for an
 * entity which v4 does not scope to Stores. One which reads the context is left to the read rules.
 */
function planChannelIdOption(call: CallExpression, plan: ApiBreakPlan) {
    const callee = call.getExpression();
    const method = Node.isPropertyAccessExpression(callee) ? callee.getName() : '';
    if (!CHANNEL_ID_OPTION_METHODS.has(method)) {
        return;
    }
    const option = call
        .getArguments()
        .map(arg => (Node.isObjectLiteralExpression(arg) ? arg.getProperty('channelId') : undefined))
        .find(property => !!property);
    if (!option || !isCoreCallee(callee) || findContextChannelReads(option).length) {
        return;
    }
    const entity = call.getArguments()[method === 'build' ? 0 : 1];
    const name = entity && coreSymbolName(entity);
    if (!name || !STORE_SCOPED_ENTITIES.has(name)) {
        const message =
            name && STORE_ENTITIES.has(name) ? channelIdOptionMessage(name) : ApiMessages.channelIdOption;
        plan.flags.push({ position: option.getStart(), message });
        return;
    }
    plan.rewritten++;
    const start = option.getStart();
    plan.edits.push(
        Node.isPropertyAssignment(option)
            ? { start, end: option.getNameNode().getEnd(), text: 'storeId' }
            : { start, end: start, text: 'storeId: ' },
    );
}

/**
 * `RequestContextService.create({ channelOrToken })`: a string becomes `salesChannelToken`, which
 * names the same SalesChannel. Anything else, such as a Channel, is flagged.
 */
function planRequestContextCreate(call: CallExpression, plan: ApiBreakPlan) {
    const callee = call.getExpression();
    if (
        !Node.isPropertyAccessExpression(callee) ||
        callee.getName() !== 'create' ||
        getCoreSymbolName(callee.getExpression().getType()) !== 'RequestContextService'
    ) {
        return;
    }
    const config = call.getArguments()[0];
    const property = Node.isObjectLiteralExpression(config)
        ? config.getProperty('channelOrToken')
        : undefined;
    if (!property || !Node.isObjectLiteralExpression(config) || config.getProperty('salesChannelToken')) {
        return;
    }
    const value = Node.isPropertyAssignment(property)
        ? property.getInitializer()
        : Node.isShorthandPropertyAssignment(property)
          ? property.getNameNode()
          : undefined;
    const type = value?.getType().getNonNullableType();
    const members = type ? (type.isUnion() ? type.getUnionTypes() : [type]) : [];
    // `channelOrToken: undefined` has no value to keep, so it is renamed like a token
    const isToken =
        value?.getText() === 'undefined' ||
        (members.length > 0 && members.every(member => member.isString() || member.isStringLiteral()));
    if (!isToken) {
        plan.flags.push({ position: property.getStart(), message: ApiMessages.channelOrToken });
        return;
    }
    plan.rewritten++;
    if (Node.isShorthandPropertyAssignment(property)) {
        plan.edits.push({
            start: property.getStart(),
            end: property.getEnd(),
            text: `salesChannelToken: ${property.getName()}`,
        });
    } else if (Node.isPropertyAssignment(property)) {
        const name = property.getNameNode();
        plan.edits.push({ start: name.getStart(), end: name.getEnd(), text: 'salesChannelToken' });
    }
}

/** The methods renamed with the Channel to Store rename, by the service that has them. */
const PRICE_API_RENAMES = new Map<string, { services: string[]; to: string }>([
    [
        'applyChannelPriceAndTax',
        { services: ['ProductPriceApplicator', 'ProductVariantService'], to: 'applyStorePriceAndTax' },
    ],
    ['applyPriceAdjustmentsIfStale', { services: ['OrderService'], to: 'repriceOrderIfStale' }],
]);

/** The field of a ProductVariant which takes the out-of-stock threshold of the Store. */
export const OUT_OF_STOCK_FIELD_RENAME = {
    from: 'useGlobalOutOfStockThreshold',
    to: 'useStoreOutOfStockThreshold',
};
const OUT_OF_STOCK_FIELD = new RegExp(`\\b${OUT_OF_STOCK_FIELD_RENAME.from}\\b`, 'g');

/** Replaces the old name of the ProductVariant field in a GraphQL document or any text of one. */
export function renameOutOfStockField(text: string): string {
    return text.replace(OUT_OF_STOCK_FIELD, OUT_OF_STOCK_FIELD_RENAME.to);
}

/**
 * Renames `ProductPriceApplicator.applyChannelPriceAndTax()` and `ProductVariantService.applyChannelPriceAndTax()`
 * to `applyStorePriceAndTax()`, `OrderService.applyPriceAdjustmentsIfStale()` to `repriceOrderIfStale()`, and the
 * `useGlobalOutOfStockThreshold` field of a ProductVariant to `useStoreOutOfStockThreshold`: as a property of an
 * object literal or a read, and in `gql` and `graphql` templates. The field is matched by name only, since the
 * type of an input object is rarely known. `MultiChannelStockLocationStrategy` imported from `@vendure/core` becomes
 * `MultiStoreStockLocationStrategy`.
 */
export function planPriceApiRenames(sourceFile: SourceFile, onNameOnlyRename?: () => void): TextEdit[] {
    const edits: TextEdit[] = [];
    for (const access of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        const name = access.getName();
        const rename = PRICE_API_RENAMES.get(name);
        const service = rename ? getCoreSymbolName(access.getExpression().getType()) : undefined;
        if (rename && service && rename.services.includes(service)) {
            const node = access.getNameNode();
            edits.push({ start: node.getStart(), end: node.getEnd(), text: rename.to });
        } else if (name === OUT_OF_STOCK_FIELD_RENAME.from) {
            const node = access.getNameNode();
            edits.push({ start: node.getStart(), end: node.getEnd(), text: OUT_OF_STOCK_FIELD_RENAME.to });
        }
    }
    for (const assignment of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
        const node = assignment.getNameNode();
        if (node.getText() === OUT_OF_STOCK_FIELD_RENAME.from) {
            edits.push({ start: node.getStart(), end: node.getEnd(), text: OUT_OF_STOCK_FIELD_RENAME.to });
        }
    }
    for (const shorthand of sourceFile.getDescendantsOfKind(SyntaxKind.ShorthandPropertyAssignment)) {
        const node = shorthand.getNameNode();
        if (node.getText() === OUT_OF_STOCK_FIELD_RENAME.from) {
            // Keeps the local variable of the old name, which the shorthand read
            edits.push({
                start: node.getStart(),
                end: node.getEnd(),
                text: `${OUT_OF_STOCK_FIELD_RENAME.to}: ${OUT_OF_STOCK_FIELD_RENAME.from}`,
            });
        }
    }
    edits.push(...planRenamedImports(sourceFile));
    for (const template of findGraphqlTemplates(sourceFile)) {
        const start = template.getStart() + 1;
        const source = sourceFile.getFullText().slice(start, template.getEnd() - 1);
        for (const match of source.matchAll(OUT_OF_STOCK_FIELD)) {
            const from = start + (match.index ?? 0);
            edits.push({ start: from, end: from + match[0].length, text: OUT_OF_STOCK_FIELD_RENAME.to });
        }
    }
    if (edits.some(edit => edit.text.includes(OUT_OF_STOCK_FIELD_RENAME.to))) {
        onNameOnlyRename?.();
    }
    return edits;
}

/**
 * Names imported from `@vendure/core` or `@vendure/common` which v4 renames. When a file imports
 * one, the import specifier and each use of it are renamed. An aliased import (`X as Y`) keeps its
 * alias, and only the imported name changes.
 */
const RENAMED_IMPORTS = new Map<string, string>([
    ['MultiChannelStockLocationStrategy', 'MultiStoreStockLocationStrategy'],
    ['DEFAULT_CHANNEL_TOKEN_KEY', 'DEFAULT_SALES_CHANNEL_TOKEN_KEY'],
]);

function planRenamedImports(sourceFile: SourceFile): TextEdit[] {
    const edits: TextEdit[] = [];
    for (const declaration of sourceFile.getImportDeclarations()) {
        const module = declaration.getModuleSpecifierValue();
        if (module !== '@vendure/core' && !module.startsWith('@vendure/common')) {
            continue;
        }
        for (const specifier of declaration.getNamedImports()) {
            const from = specifier.getName();
            const to = RENAMED_IMPORTS.get(from);
            if (!to) {
                continue;
            }
            const nameNode = specifier.getNameNode();
            edits.push({ start: nameNode.getStart(), end: nameNode.getEnd(), text: to });
            if (specifier.getAliasNode()) {
                continue;
            }
            for (const identifier of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
                if (
                    identifier.getText() === from &&
                    !specifier.containsRange(identifier.getPos(), identifier.getEnd())
                ) {
                    edits.push({ start: identifier.getStart(), end: identifier.getEnd(), text: to });
                }
            }
        }
    }
    return edits;
}

/**
 * Renames the `channelTokenKey` of the `apiOptions` of a config to `salesChannelTokenKey`, which
 * takes the same value. A config which already sets `salesChannelTokenKey` is left alone and reported with
 * `onLeft`, since the two cannot both be set.
 */
export function planApiOptionsRenames(sourceFile: SourceFile, onLeft?: (line: number) => void): TextEdit[] {
    const edits: TextEdit[] = [];
    for (const assignment of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
        const options = assignment.getParent();
        const owner = options.getParent();
        if (
            assignment.getName() === 'channelTokenKey' &&
            Node.isObjectLiteralExpression(options) &&
            Node.isPropertyAssignment(owner) &&
            owner.getName() === 'apiOptions'
        ) {
            if (options.getProperty('salesChannelTokenKey')) {
                onLeft?.(assignment.getStartLineNumber());
                continue;
            }
            const node = assignment.getNameNode();
            edits.push({ start: node.getStart(), end: node.getEnd(), text: 'salesChannelTokenKey' });
        }
    }
    return edits;
}

function flagExternalAuthRoles(call: CallExpression, plan: ApiBreakPlan) {
    const callee = call.getExpression();
    if (
        !Node.isPropertyAccessExpression(callee) ||
        callee.getName() !== 'createAdministratorAndUser' ||
        getCoreSymbolName(callee.getExpression().getType()) !== 'ExternalAuthenticationService'
    ) {
        return;
    }
    const config = call.getArguments()[1];
    const roles = Node.isObjectLiteralExpression(config) ? config.getProperty('roles') : undefined;
    if (roles) {
        plan.flags.push({ position: roles.getStart(), message: ApiMessages.externalAuthRoles });
    }
}

function isVendureType(type: Type, name: string): boolean {
    const nonNullable = type.getNonNullableType();
    const symbol = nonNullable.getAliasSymbol() ?? nonNullable.getSymbol();
    return symbol?.getName() === name && isDeclaredInVendure(symbol);
}
