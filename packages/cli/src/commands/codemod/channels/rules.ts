import {
    CallExpression,
    Node,
    PropertyAccessExpression,
    PropertyAssignment,
    SyntaxKind,
    Type,
} from 'ts-morph';

import { isCoreSymbol, isDeclaredInCore } from '../shared/core-symbols.js';
import { TextEdit } from '../shared/text-edits.js';

/**
 * What a read of `ctx.channel` or `ctx.channelId` needs in the v4 model, where a Channel is split
 * into a Store (catalog, orders, stock settings), a Market (currency, languages, tax settings),
 * a SalesChannel (storefront token) and a CustomerPool (customer identity).
 */
export type ChannelReadIntent = 'store' | 'market' | 'salesChannel' | 'pool' | 'global' | 'unknown';

export type ChannelReadDecision =
    | {
          action: 'rewrite';
          intent: ChannelReadIntent;
          edits: TextEdit[];
          reason: string;
          /** Notes written above the rewritten line, for later migration steps */
          notes?: RewriteNote[];
      }
    | { action: 'flag'; intent: ChannelReadIntent; message: string };

/**
 * Channel fields whose new home is clear. `ctx.channel.<key>` becomes `ctx.<value>`.
 * A Store has a default language; a global context, which has no Store, uses the language in
 * the config, so `defaultLanguageCode` is flagged instead when the read looks like it runs there.
 */
export interface FieldRewrite {
    target: 'store' | 'market';
    field: string;
}

export const FIELD_REWRITES = new Map<string, FieldRewrite>([
    ['defaultCurrencyCode', { target: 'market', field: 'currencyCode' }],
    ['pricesIncludeTax', { target: 'market', field: 'pricesIncludeTax' }],
    ['defaultTaxZone', { target: 'market', field: 'defaultTaxZone' }],
    ['defaultShippingZone', { target: 'market', field: 'defaultShippingZone' }],
    ['taxCountryCode', { target: 'market', field: 'taxCountryCode' }],
    ['availableLanguageCodes', { target: 'market', field: 'availableLanguageCodes' }],
    ['defaultLanguageCode', { target: 'store', field: 'defaultLanguageCode' }],
    ['trackInventory', { target: 'store', field: 'trackInventory' }],
    ['outOfStockThreshold', { target: 'store', field: 'outOfStockThreshold' }],
]);

/**
 * Core entities whose channel filter becomes a Store filter: a `ctx.channelId` that filters one
 * of them becomes `ctx.storeId`. In the v4 ownership model they reach a Store in different ways:
 * - assigned to Stores: Product (ProductStore rows), ProductVariant (Listing rows), Collection
 *   (CollectionStore rows) and StockLocation;
 * - records of one Store: Order and its OrderLines;
 * - owned by a Store: PaymentMethod;
 * - children that follow their parent: ProductOption (its group) and StockLevel (its location);
 * - owned by a Store, globally or by a Seller, with no assignment: ProductOptionGroup, Facet,
 *   FacetValue, Asset, Promotion and ShippingMethod.
 *
 * The entities in {@link OWNED_ENTITIES} can also be global or Seller-owned, so a Store filter on
 * them is only a first step and the rewrite carries a note. The exception is a read of Product,
 * ProductVariant or Collection through one of the core methods in `CATALOG_READ_METHODS`, or with
 * the option of one in `CHANNEL_ID_OPTION_METHODS`, which apply the Store catalog rule and so need no note.
 */
export const STORE_ENTITIES = new Set([
    'Product',
    'ProductVariant',
    'Collection',
    'Facet',
    'FacetValue',
    'Asset',
    'ProductOptionGroup',
    'ProductOption',
    'Promotion',
    'ShippingMethod',
    'PaymentMethod',
    'StockLocation',
    'StockLevel',
    'Order',
    'OrderLine',
]);
/**
 * Entities with owner columns that allow a global or Seller owner (the RFC ownership table). A
 * Store membership filter misses those rows, so the owner filters must replace it, except for
 * the catalog reads through core methods in `CATALOG_READ_METHODS`.
 */
export const OWNED_ENTITIES = new Set([
    'Product',
    'ProductVariant',
    'ProductOptionGroup',
    'ProductOption',
    'Facet',
    'FacetValue',
    'Asset',
    'Collection',
    'Promotion',
    'ShippingMethod',
    'StockLocation',
]);
export interface RewriteNote {
    message: string;
}

export const OWNER_FILTER_NOTE: RewriteNote = {
    message: 'a Store filter misses global and Seller-owned rows; use the owner filters',
};
/**
 * A query builder rewrite keeps the SQL: `{ channelId: ctx.storeId }` still binds to a join on
 * `<alias>.channels`, which changes when the entity's Store relation replaces its channels.
 */
export function joinPathNote(joinPath: string, entityName: string): RewriteNote {
    // findInStore() accepts Product and Collection, whose rows are keyed by Store. Other entities have no Store shape yet
    const fix = STORE_ASSIGNED_ENTITIES.has(entityName)
        ? 'use findInStore() or the ListQueryBuilder storeId option'
        : 'update the join with it';
    return {
        message: `the join on ${joinPath} changes with the entity's Store relation; ${fix}`,
    };
}

const STORE_ASSIGNED_ENTITIES = new Set(['Product', 'Collection']);

/**
 * The core entities which v4 scopes to Stores: those with Store assignment rows, and the StoreRecords.
 * `findOneInStore()`, `findByIdsInStore()` and the `storeId` option of `getEntityOrThrow()` and
 * `ListQueryBuilder.build()` throw for any other.
 */
export const STORE_SCOPED_ENTITIES = new Set([
    'Product',
    'ProductVariant',
    'Collection',
    'StockLocation',
    'Order',
]);
/** The entities of {@link STORE_ENTITIES} with no scope of their own */
export const CHILD_ENTITIES = new Set(['ProductOption', 'StockLevel', 'OrderLine']);
/** The core entities with owners which v4 does not scope to Stores, and which can be read by owner only */
export const OWNER_READ_ENTITIES = new Set([
    'ProductOptionGroup',
    'Facet',
    'FacetValue',
    'Asset',
    'Promotion',
    'ShippingMethod',
    'PaymentMethod',
    'Role',
]);
/** The core entities with a `poolId` */
export const POOL_SCOPED_ENTITIES = new Set(['Customer', 'CustomerGroup']);
/** The methods whose options had a `channelId` in v3, and have a `storeId` in v4 */
export const CHANNEL_ID_OPTION_METHODS = new Set(['getEntityOrThrow', 'build']);

const POOL_ENTITIES = new Set(['Customer', 'CustomerGroup', 'Address']);
const PRICE_ENTITIES = new Set(['ProductVariantPrice']);
const PERMISSION_ENTITIES = new Set(['Role', 'RoleAssignment', 'ApiKey', 'Administrator', 'McpOauthGrant']);

/** Methods that take the channel's id as an argument together with the entity they query. */
const CHANNEL_QUERY_METHODS = new Set([
    'findOneInChannel',
    'findByIdsInChannel',
    'findInChannel',
    'getEntityOrThrow',
    'restrictToStoreMembers',
]);
/** Repository methods whose options object is `{ where: ... }`; the `*By` methods take the where object itself. */
const FIND_OPTIONS_METHODS = new Set(['find', 'findOne', 'findAndCount', 'count', 'exists', 'findOneOrFail']);
const FIND_WHERE_METHODS = new Set([
    'findBy',
    'findOneBy',
    'findAndCountBy',
    'countBy',
    'existsBy',
    'findOneByOrFail',
]);
const QUERY_BUILDER_WHERE = new Set(['where', 'andWhere', 'orWhere']);
const QUERY_BUILDER_JOIN = /^(left|inner)Join(AndSelect)?$/;
const TAX_ZONE_CACHE_KEY = /^CacheKey\.ActiveTaxZone(_PPA)?$/;
const TAX_STRATEGY_METHODS = new Set(['determineTaxZone', 'resolveTaxCountryCode', 'findIncludedTaxRate']);
const IDENTITY_SCOPE_METHODS = new Set(['isCustomerInChannelScope', 'getScopeForChannel']);
const ROLE_SCOPE = new RegExp(
    [
        'roleAssignment',
        'replaceRolesOnChannel',
        'userHas(?:Any|All)?PermissionsOnChannel',
        'userHasPermissionOnChannel',
        'userHasAllPermissions',
        'assignRole',
        'createRoleEntity',
        'createAssignments',
    ].join('|'),
    'i',
);
/**
 * The v3 permission checks of the RoleService which take a Channel id. v4 has
 * `userHasPermissionsFresh(ctx, permissions, target)` and `userHasAllPermissionsFresh()`, whose
 * target is `{ kind: 'store', storeId }`, the same id.
 */
export const CHANNEL_PERMISSION_CHECKS =
    /^userHas(?:Any|All)?PermissionsOnChannel$|^userHasPermissionOnChannel$/;

/**
 * The edits which turn a v3 RoleService check, `userHas*OnChannel(ctx, channelId, permissions)`,
 * into its v4 form: the permissions come second, a single permission becomes a list, and the
 * target, the Store with the given id, comes last.
 */
export function rewriteRoleServiceCheck(
    call: CallExpression,
    method: string,
    storeIdText: string,
): TextEdit[] {
    const callee = call.getExpression();
    const [, channelArg, permissionsArg] = call.getArguments();
    if (!Node.isPropertyAccessExpression(callee) || !channelArg || !permissionsArg) {
        return [];
    }
    const permissions =
        method === 'userHasPermissionOnChannel' ? `[${permissionsArg.getText()}]` : permissionsArg.getText();
    return [
        rename(
            callee.getNameNode(),
            method.startsWith('userHasAll') ? 'userHasAllPermissionsFresh' : 'userHasPermissionsFresh',
        ),
        {
            start: channelArg.getStart(),
            end: permissionsArg.getEnd(),
            text: `${permissions}, ${storeTarget(storeIdText)}`,
        },
    ];
}

/** The permission target of the Store with the given id */
export function storeTarget(storeIdText: string): string {
    return `{ kind: 'store', storeId: ${storeIdText} }`;
}
/** The flag of a query on a project entity, which the entity shape rewrites remove once they apply. */
export const UNINFERRED_SCOPE =
    'whether it belongs to a Store, the CustomerPool or a Seller cannot be inferred';

/** The checks of a RequestContext, whose target is an EntityOwner in v4, not a Channel id. */
export const CONTEXT_PERMISSION_CHECKS = new Set(['userHasPermissions', 'userHasAllPermissions']);
const CONFIG_LANGUAGE_DEFAULT = /configService\.defaultLanguageCode|DEFAULT_LANGUAGE_CODE/;
const GLOBAL_CHECK = /\bisGlobal\b|DEFAULT_CHANNEL_CODE/;

export const Hints = {
    store: 'ctx.store',
    storeId: 'ctx.storeId',
    market: 'ctx.market',
    marketId: 'ctx.marketId',
    salesChannel: 'ctx.salesChannel',
    pool: 'ctx.pool',
    isGlobal: 'ctx.isGlobal',
} as const;

/**
 * True if the type is `RequestContext` from `@vendure/core`, a subclass of it, or a union that
 * contains one. A project's own class called `RequestContext` is not matched.
 */
export function isRequestContextType(type: Type, depth = 0): boolean {
    if (depth > 5) {
        return false;
    }
    if (type.isUnion()) {
        return type.getUnionTypes().some(member => isRequestContextType(member, depth + 1));
    }

    const symbol = type.getSymbol();
    if (symbol?.getName() === 'RequestContext' && isDeclaredInCore(symbol)) {
        return true;
    }
    return type.getBaseTypes().some(base => isRequestContextType(base, depth + 1));
}

function flag(intent: ChannelReadIntent, reason: string, hint?: string): ChannelReadDecision {
    const sentence = /[.?]$/.test(reason) ? reason : `${reason}.`;
    return { action: 'flag', intent, message: hint ? `${sentence} Likely ${hint}.` : sentence };
}

function rename(node: Node, text: string): TextEdit {
    return { start: node.getStart(), end: node.getEnd(), text };
}

interface ReadContext {
    /** `ctx.channel` or `ctx.channelId` */
    access: PropertyAccessExpression;
    /** The outermost property access of the chain, such as `ctx.channel.code` */
    chain: Node;
    /** The access of a field of the channel, such as `ctx.channel!.code` */
    fieldAccess?: PropertyAccessExpression;
    /** The node whose parent uses the value, past `!`, `(...)` and `as` */
    use: Node;
    statementText: string;
    calleeText: string;
    /** The callee of the call that uses the value, such as `strategy.determineTaxZone` */
    callee?: Node;
    entity?: QueriedEntity;
}

/**
 * Decides what to do with one read of `ctx.channel` or `ctx.channelId`. A read is rewritten only
 * when its target is clear from the read alone; everything else gets a flag that says why, with
 * the likely replacement when there is one.
 */
export function decideChannelRead(access: PropertyAccessExpression): ChannelReadDecision {
    const read = describeRead(access);
    const permissionCheck = decidePermissionCheck(read, access);
    if (permissionCheck) {
        return permissionCheck;
    }
    if (access.getName() === 'channelId') {
        return decideChannelId(read, access.getNameNode());
    }
    const fieldAccess = read.fieldAccess;
    const field = fieldAccess?.getName();
    if (!fieldAccess || !field) {
        return decideWholeChannel(read, access);
    }
    if (field === 'id') {
        if (fieldAccess.hasQuestionDotToken()) {
            return flag(
                'store',
                'ctx.channel?.id: the id accessors throw when their scope is not set, so an optional read needs a decision',
                Hints.storeId,
            );
        }
        // ctx.channel.id -> ctx.storeId (the rewrite covers `channel.id`)
        const decision = decideChannelId(read, access.getNameNode());
        if (decision.action === 'rewrite') {
            const target = decision.edits[0].text;
            return {
                ...decision,
                edits: [
                    { start: access.getNameNode().getStart(), end: fieldAccess.getEnd(), text: target },
                    ...decision.edits.slice(1),
                ],
            };
        }
        return decision;
    }
    // A Map, so that `ctx.channel.toString()` does not find Object.prototype.toString
    const rewrite = FIELD_REWRITES.get(field);
    if (rewrite) {
        if (field === 'defaultLanguageCode' && mayRunInGlobalContext(read)) {
            return flag(
                'store',
                'defaultLanguageCode moves to the Store, but this read looks like a translation fallback ' +
                    'that also runs in a global context, which has no Store and uses the default language in the config',
                'ctx.isGlobal ? <config default language> : ctx.store.defaultLanguageCode',
            );
        }
        // A plain `.`, never `?.`: ctx.store and ctx.market are optional, so tsc reports the read in
        // a strict project, and it throws at runtime in a global context, which has no Store or
        // Market. A silent `undefined` would hide the missing scope. An existing `?.` or `!` is kept.
        const edits = [rename(access.getNameNode(), rewrite.target)];
        if (rewrite.field !== field) {
            edits.push(rename(fieldAccess.getNameNode(), rewrite.field));
        }
        return {
            action: 'rewrite',
            intent: rewrite.target,
            edits,
            reason: `${field} -> ${rewrite.target}.${rewrite.field}`,
        };
    }
    if (field === 'code' && /DEFAULT_CHANNEL_CODE/.test(read.statementText)) {
        return flag(
            'global',
            'Compares with the default channel code, which v4 removes: the global scope replaces the default channel',
            Hints.isGlobal,
        );
    }
    if (field === 'code') {
        return flag(
            'unknown',
            'ctx.channel.code used as a key or label: the Store and the SalesChannel each have their own code',
            'ctx.store.code',
        );
    }
    if (field === 'token') {
        return flag(
            'salesChannel',
            'The channel token becomes the SalesChannel token, but rebuilding a context needs the Store and Market ids, not a token',
            'ctx.salesChannel.token, or ctx.storeId and ctx.marketId in a job payload',
        );
    }
    if (field === 'customFields') {
        return flag(
            'store',
            'Channel custom fields move to the Store; a field that varies by region may belong on the Market',
            'ctx.store.customFields',
        );
    }
    if (field === 'availableCurrencyCodes') {
        return flag('market', 'A Market has exactly one currency', 'ctx.market.currencyCode');
    }
    if (field === 'seller' || field === 'sellerId') {
        return flag('unknown', `ctx.channel.${field}: a seller is no longer reached through the channel`);
    }
    return flag('unknown', `ctx.channel.${field} has no mapped home in Store, Market or SalesChannel`);
}

/**
 * `roleService.userHasPermissionOnChannel(ctx, ctx.channelId, permission)` and its Any and All
 * variants become `userHasPermissionsFresh(ctx, [permission], { kind: 'store', storeId: ctx.storeId })`
 * (see {@link rewriteRoleServiceCheck}), and `ctx.userHasPermissions(permissions, ctx.channelId)`
 * becomes `ctx.userHasPermissions(permissions, { kind: 'store', storeId: ctx.storeId })`: the Store
 * of a Channel has the Channel's id, so the mapping is one to one. Undefined when the read is not
 * the second argument of such a call, so the other rules apply.
 */
function decidePermissionCheck(
    read: ReadContext,
    access: PropertyAccessExpression,
): ChannelReadDecision | undefined {
    const callee = read.callee;
    const call = read.use.getParent();
    if (!callee || !Node.isPropertyAccessExpression(callee) || !call || !Node.isCallExpression(call)) {
        return undefined;
    }
    const method = callee.getName();
    const isRoleServiceCheck = CHANNEL_PERMISSION_CHECKS.test(method);
    const isContextCheck =
        CONTEXT_PERMISSION_CHECKS.has(method) && isRequestContextType(callee.getExpression().getType());
    if ((!isRoleServiceCheck && !isContextCheck) || call.getArguments()[1] !== read.use) {
        return undefined;
    }
    const base = access.getExpression();
    const isChannelId = access.getName() === 'channelId' && read.use === access;
    const isChannelDotId =
        access.getName() === 'channel' &&
        read.use === read.fieldAccess &&
        read.fieldAccess.getName() === 'id';
    const baseText = isChannelDotId ? access.getExpression().getText() : base.getText();
    if ((!isChannelId && !isChannelDotId) || (isChannelDotId && read.fieldAccess?.hasQuestionDotToken())) {
        return undefined;
    }
    const storeIdText = `${baseText}.storeId`;
    return {
        action: 'rewrite',
        intent: 'store',
        edits: isRoleServiceCheck
            ? rewriteRoleServiceCheck(call, method, storeIdText)
            : [{ start: read.use.getStart(), end: read.use.getEnd(), text: storeTarget(storeIdText) }],
        reason: 'the permission check takes the Store, which has the id of the Channel',
    };
}

function decideWholeChannel(read: ReadContext, access: PropertyAccessExpression): ChannelReadDecision {
    const parent = read.use.getParent();
    if (TAX_STRATEGY_METHODS.has(lastName(read.calleeText)) && isCoreCallee(read.callee)) {
        return {
            action: 'rewrite',
            intent: 'market',
            edits: [rename(access.getNameNode(), 'market')],
            reason: 'tax zone and tax country come from the Market',
        };
    }
    if (lastName(read.calleeText) === 'resolveOutOfStockThreshold' && isCoreCallee(read.callee)) {
        return {
            action: 'rewrite',
            intent: 'store',
            edits: [rename(access.getNameNode(), 'store')],
            reason: 'the out-of-stock threshold is a Store setting',
        };
    }
    if (IDENTITY_SCOPE_METHODS.has(lastName(read.calleeText))) {
        return flag('pool', 'Customer identity is scoped by the CustomerPool', Hints.pool);
    }
    if (parent && (Node.isReturnStatement(parent) || Node.isArrowFunction(parent))) {
        return flag(
            'unknown',
            'Returns the whole Channel: does the caller need the Store, the Market or the SalesChannel?',
        );
    }
    if (read.callee) {
        return flag(
            'unknown',
            `Passes the whole Channel to ${lastName(read.calleeText)}(): does it need the Store, the Market or the SalesChannel?`,
        );
    }
    return flag(
        'unknown',
        'Uses the whole Channel: does this code need the Store, the Market or the SalesChannel?',
    );
}

/** The flag of a `channelId` option on a core entity of {@link STORE_ENTITIES} not scoped to Stores. */
export function channelIdOptionMessage(entityName: string): string {
    return CHILD_ENTITIES.has(entityName)
        ? `${entityName} has no scope of its own in v4, which has no channelId option: drop the option, ` +
              'and check the scope of its parent'
        : `${entityName} has owners in v4, which has no channelId option: pass ` +
              "owners: [{ kind: 'global' }, { kind: 'store', storeId: ctx.storeId }] instead";
}

function decideChannelId(read: ReadContext, name: Node): ChannelReadDecision {
    const lineText = read.statementText.split('\n')[0];
    const entity = read.entity;
    if (TAX_ZONE_CACHE_KEY.test(read.calleeText) && isCoreCallee(read.callee)) {
        return {
            action: 'rewrite',
            intent: 'market',
            edits: [rename(name, 'marketId')],
            reason: 'the tax zone cache key is per Market',
        };
    }
    if (entity && PERMISSION_ENTITIES.has(entity.name)) {
        return flag(
            'unknown',
            `Permission scope (${entity.name}): a role is held globally, in a Store or for a Seller`,
        );
    }
    if (ROLE_SCOPE.test(read.calleeText + read.statementText.slice(0, 200))) {
        return flag('unknown', 'Permission scope: a role is held globally, in a Store or for a Seller');
    }
    if (entity && POOL_ENTITIES.has(entity.name)) {
        return flag('pool', `${entity.name} belongs to the CustomerPool`, Hints.pool);
    }
    if (entity && PRICE_ENTITIES.has(entity.name)) {
        return flag(
            'market',
            `${entity.name} was removed: prices are PriceListEntry rows of PriceLists, owned by a Store or Seller`,
            'the base PriceList of ctx.storeId in ctx.currencyCode',
        );
    }
    if (entity && entity.isCore && STORE_ENTITIES.has(entity.name) && !entity.isDirectFilter) {
        return flag(
            'store',
            `Query on ${entity.name}, but the channel filter may be on a joined relation or a query builder condition`,
            `${Hints.storeId} if the filter is on the ${entity.name} itself`,
        );
    }
    if (entity && entity.isCore && STORE_ENTITIES.has(entity.name)) {
        const option = findChannelIdOption(read.access);
        if (option && !STORE_SCOPED_ENTITIES.has(entity.name)) {
            return flag('store', channelIdOptionMessage(entity.name));
        }
        return {
            action: 'rewrite',
            intent: 'store',
            edits: [rename(name, 'storeId'), ...(option ? [rename(option.getNameNode(), 'storeId')] : [])],
            reason: `${entity.name} is Store-scoped`,
            notes: [
                ...(OWNED_ENTITIES.has(entity.name) && !readsStoreCatalog(read, entity.name, option)
                    ? [OWNER_FILTER_NOTE]
                    : []),
                ...(entity.joinPath ? [joinPathNote(entity.joinPath, entity.name)] : []),
            ],
        };
    }
    if (entity) {
        return flag(
            'unknown',
            `${entity.name}: ${UNINFERRED_SCOPE}`,
            `${Hints.storeId} if it becomes StoreAware`,
        );
    }
    // An identifier `key`, or one ending in `cache`/`Cache` with an optional `Key`: `cacheKey`,
    // `CacheKey.X`, `requestCache`. Not `monkey`, `apiKey` or `Object.keys`.
    if (/\b(?:\w*[cC]ache(?:Key)?|key)\b/.test(read.calleeText + lineText)) {
        return flag(
            'unknown',
            'Cache key: it depends on what the cached value varies by',
            `${Hints.storeId} or ${Hints.marketId}`,
        );
    }
    if (/\bdefaultChannel\b|getDefaultChannel|DEFAULT_CHANNEL_CODE/.test(read.statementText.slice(0, 400))) {
        return flag(
            'global',
            'Compares with the default channel, which v4 removes: the global scope replaces it',
            Hints.isGlobal,
        );
    }
    const callName = lastName(read.calleeText);
    if (QUERY_BUILDER_WHERE.has(callName) || QUERY_BUILDER_JOIN.test(callName)) {
        return flag(
            'unknown',
            'Query builder condition on a channel join, in a query whose entity is not visible here',
            `${Hints.storeId} if the joined entity is StoreAware`,
        );
    }
    if (
        /\.channels\b|channels:/.test(read.statementText.slice(0, 400)) ||
        /idsAreEqual/.test(read.calleeText)
    ) {
        return flag(
            'unknown',
            'Membership test against a channels relation: is the entity StoreAware, in the CustomerPool, or something else?',
            `${Hints.storeId} for a StoreAware entity`,
        );
    }
    return flag('unknown', 'ctx.channelId used with no recognisable intent', `${Hints.storeId}`);
}

/**
 * A `defaultLanguageCode` read that falls back to the config's default language, reads an
 * optional context, or sits next to a global-scope check is written to work without a Store.
 */
function mayRunInGlobalContext(read: ReadContext): boolean {
    const receiver = read.access.getExpression();
    if (read.access.hasQuestionDotToken() || receiver.getType().isNullable()) {
        return true;
    }
    const parent = read.use.getParent();
    if (Node.isBinaryExpression(parent)) {
        const operator = parent.getOperatorToken().getKind();
        if (operator === SyntaxKind.QuestionQuestionToken || operator === SyntaxKind.BarBarToken) {
            return true;
        }
    }
    if (Node.isArrayLiteralExpression(parent)) {
        if (parent.getElements().some(element => CONFIG_LANGUAGE_DEFAULT.test(element.getText()))) {
            return true;
        }
    }
    const fn = read.access.getFirstAncestor(
        a =>
            Node.isFunctionDeclaration(a) ||
            Node.isMethodDeclaration(a) ||
            Node.isArrowFunction(a) ||
            Node.isFunctionExpression(a),
    );
    return !!fn && GLOBAL_CHECK.test(fn.getText());
}

function describeRead(access: PropertyAccessExpression): ReadContext {
    // ctx.channel.code, ctx.channel?.code and ctx.channel!.code
    let base: Node = access;
    while (Node.isNonNullExpression(base.getParent())) {
        base = base.getParentOrThrow();
    }
    const baseParent = base.getParent();
    const fieldAccess =
        Node.isPropertyAccessExpression(baseParent) && baseParent.getExpression() === base
            ? baseParent
            : undefined;
    let chain: Node = fieldAccess ?? access;
    for (
        let next = chain.getParent();
        next && Node.isPropertyAccessExpression(next) && next.getExpression() === chain;
        next = chain.getParent()
    ) {
        chain = next;
    }
    let use: Node = chain;
    for (
        let next = use.getParent();
        next &&
        (Node.isNonNullExpression(next) || Node.isParenthesizedExpression(next) || Node.isAsExpression(next));
        next = use.getParent()
    ) {
        use = next;
    }
    const statement = access.getFirstAncestor(a => Node.isStatement(a));
    const parent = use.getParent();
    let callee: Node | undefined;
    if (parent && Node.isCallExpression(parent) && parent.getExpression() !== use) {
        callee = parent.getExpression();
    } else if (parent && Node.isPropertyAssignment(parent)) {
        const call = parent.getParent()?.getParent();
        if (call && Node.isCallExpression(call)) {
            callee = call.getExpression();
        }
    }
    const calleeText = callee?.getText() ?? '';
    return {
        access,
        chain,
        fieldAccess,
        use,
        statementText: statement?.getText() ?? '',
        calleeText,
        callee,
        entity: findQueriedEntity(access),
    };
}

interface QueriedEntity {
    name: string;
    isCore: boolean;
    /** True when the read filters the queried entity itself, not a joined relation */
    isDirectFilter: boolean;
    /** The channels join of a query builder filter, such as `product.channels` */
    joinPath?: string;
}

/**
 * True if the called function or method is declared in `@vendure/core`, such as
 * `TaxZoneStrategy.determineTaxZone`. A project's own function with the same name is not matched.
 */
export function isCoreCallee(callee: Node | undefined): boolean {
    if (!callee) {
        return false;
    }
    const target = Node.isPropertyAccessExpression(callee) ? callee.getNameNode() : callee;
    return isCoreSymbol(target);
}

const CATALOG_ENTITIES = new Set(['Product', 'ProductVariant', 'Collection']);
const CATALOG_READ_METHODS = new Set(['restrictToStoreMembers']);

/**
 * True for a read of the catalog through the core methods which apply the Store's catalog rule:
 * they list the Store's own rows and the global rows it lists, so the owner note does not apply.
 */
function readsStoreCatalog(
    read: ReadContext,
    entityName: string,
    option: PropertyAssignment | undefined,
): boolean {
    return (
        CATALOG_ENTITIES.has(entityName) &&
        (!!option || (CATALOG_READ_METHODS.has(lastName(read.calleeText)) && isCoreCallee(read.callee)))
    );
}

/**
 * The `channelId` option of a core `getEntityOrThrow()` or `ListQueryBuilder.build()` call which
 * holds the read, also inside a condition or a cast. v4 names the option `storeId`.
 */
function findChannelIdOption(access: PropertyAccessExpression): PropertyAssignment | undefined {
    const option = access.getFirstAncestorByKind(SyntaxKind.PropertyAssignment);
    const call = option
        ?.getParentIfKind(SyntaxKind.ObjectLiteralExpression)
        ?.getParentIfKind(SyntaxKind.CallExpression);
    const callee = call?.getExpression();
    return option?.getName() === 'channelId' &&
        callee &&
        CHANNEL_ID_OPTION_METHODS.has(lastName(callee.getText())) &&
        isCoreCallee(callee)
        ? option
        : undefined;
}

/** `this.connection.getRepository` -> `getRepository` */
function lastName(calleeText: string): string {
    return calleeText.split('.').pop()?.trim() ?? '';
}

function entityArg(arg: Node | undefined): Pick<QueriedEntity, 'name' | 'isCore'> | undefined {
    if (arg && Node.isIdentifier(arg) && /^[A-Z]/.test(arg.getText())) {
        return { name: arg.getText(), isCore: isCoreSymbol(arg) };
    }
    return undefined;
}

/** The reads of `channel` and `channelId` of a RequestContext in the node, itself included. */
export function findContextChannelReads(node: Node): PropertyAccessExpression[] {
    return [node, ...node.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)].filter(
        (access): access is PropertyAccessExpression =>
            Node.isPropertyAccessExpression(access) &&
            (access.getName() === 'channel' || access.getName() === 'channelId') &&
            isRequestContextType(access.getExpression().getType()),
    );
}

/** Strips `!` and parentheses. */
export function unwrap(node: Node): Node {
    let current = node;
    while (Node.isNonNullExpression(current) || Node.isParenthesizedExpression(current)) {
        current = current.getExpression();
    }
    return current;
}

/**
 * The property names from an argument down to the read, such as `['where', 'channels', 'id']`
 * for `{ where: { channels: { id: ctx.channelId } } }`. Undefined when the read is not reached
 * through object literals only.
 */
function propertyPath(arg: Node, read: Node): string[] | undefined {
    const path: string[] = [];
    let node: Node = read;
    while (node !== arg) {
        const parent = node.getParent();
        if (!parent) {
            return undefined;
        }
        if (Node.isPropertyAssignment(parent) && parent.getInitializer() === node) {
            path.unshift(parent.getName());
        } else if (Node.isShorthandPropertyAssignment(parent)) {
            path.unshift(parent.getName());
        } else if (
            !Node.isObjectLiteralExpression(parent) &&
            !Node.isArrayLiteralExpression(parent) &&
            !Node.isNonNullExpression(parent) &&
            !Node.isAsExpression(parent) &&
            // `channelId: isShop ? undefined : ctx.channelId`
            !(Node.isConditionalExpression(parent) && parent.getCondition() !== node)
        ) {
            return undefined;
        }
        node = parent;
    }
    return path;
}

function isRootChannelFilter(path: string[] | undefined): boolean {
    const p = path?.join('.');
    return p === 'channels.id' || p === 'channelId';
}

/**
 * The node that holds the channel id: `ctx.channelId`, `ctx.channel.id` or `ctx.channel!.id`, past
 * a trailing `!`, `(...)` or `as`, so that `{ channelId: ctx.channelId! }` is still a direct filter.
 */
function valueNode(access: PropertyAccessExpression): Node {
    let node: Node = access;
    while (Node.isNonNullExpression(node.getParent())) {
        node = node.getParentOrThrow();
    }
    const parent = node.getParent();
    if (
        access.getName() === 'channel' &&
        Node.isPropertyAccessExpression(parent) &&
        parent.getExpression() === node &&
        parent.getName() === 'id'
    ) {
        node = parent;
    }
    for (
        let next = node.getParent();
        next &&
        (Node.isNonNullExpression(next) || Node.isParenthesizedExpression(next) || Node.isAsExpression(next));
        next = node.getParent()
    ) {
        node = next;
    }
    return node;
}

/**
 * Finds the entity queried by the call that encloses the read in its arguments, and whether the
 * read filters that entity itself:
 * - `findOneInChannel(ctx, Product, id, ctx.channelId)` and `getEntityOrThrow(..., { channelId })`
 * - `ListQueryBuilder.build(Product, options, { channelId: ctx.channelId })`
 * - `getRepository(ctx, Product).find({ where: { channels: { id: ctx.channelId } } })`
 * - `getRepository(ctx, Product).createQueryBuilder('product').leftJoin('product.channels', 'channel')
 *   .where('channel.id = :channelId', { channelId: ctx.channelId })`
 *
 * Anything else on a repository, such as a filter on a joined `customer.channels`, is found with
 * `isDirectFilter: false`. Only calls within the read's statement are searched.
 */
function findQueriedEntity(access: PropertyAccessExpression): QueriedEntity | undefined {
    const read = valueNode(access);
    for (let node = access.getParent(); node && !Node.isStatement(node); node = node.getParent()) {
        if (!Node.isCallExpression(node)) {
            continue;
        }
        const args = node.getArguments();
        const arg = args.find(a => a.getPos() <= access.getPos() && access.getEnd() <= a.getEnd());
        if (!arg) {
            continue;
        }
        const method = lastName(node.getExpression().getText());
        const isChannelQuery = CHANNEL_QUERY_METHODS.has(method) && isCoreCallee(node.getExpression());
        if (isChannelQuery || (method === 'build' && isListQueryBuilderCall(node))) {
            const entity = args.map(a => entityArg(a)).find(e => !!e);
            if (entity) {
                const path = propertyPath(arg, read);
                const isDirectFilter = unwrap(arg) === unwrap(read) || path?.join('.') === 'channelId';
                return { ...entity, isDirectFilter };
            }
        }
        const repository = findRepositoryCall(node);
        if (repository) {
            return { ...repository.entity, ...isDirectRepositoryFilter(node, arg, read, repository.call) };
        }
    }
    return undefined;
}

function isListQueryBuilderCall(call: CallExpression): boolean {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) {
        return false;
    }
    const type = callee.getExpression().getType();
    return type.getSymbol()?.getName() === 'ListQueryBuilder' && isDeclaredInCore(type.getSymbol());
}

/** Walks the callee's receiver chain for `getRepository(ctx, X)`. */
function findRepositoryCall(call: CallExpression) {
    let callee: Node | undefined = call.getExpression();
    while (callee) {
        if (Node.isCallExpression(callee)) {
            if (lastName(callee.getExpression().getText()) === 'getRepository') {
                const entity = entityArg(callee.getArguments()[1]);
                return entity ? { entity, call: callee } : undefined;
            }
            callee = callee.getExpression();
        } else if (Node.isPropertyAccessExpression(callee) || Node.isNonNullExpression(callee)) {
            callee = callee.getExpression();
        } else {
            return undefined;
        }
    }
    return undefined;
}

function isDirectRepositoryFilter(
    call: CallExpression,
    arg: Node,
    read: Node,
    repositoryCall: CallExpression,
): Pick<QueriedEntity, 'isDirectFilter' | 'joinPath'> {
    const direct = (isDirectFilter: boolean) => ({ isDirectFilter });
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) {
        return direct(false);
    }
    const method = callee.getName();
    const receiver = unwrap(callee.getExpression());
    const path = propertyPath(arg, read);
    if (receiver === repositoryCall) {
        if (FIND_WHERE_METHODS.has(method) || method === 'delete') {
            return direct(isRootChannelFilter(path));
        }
        if (FIND_OPTIONS_METHODS.has(method)) {
            return direct(path?.[0] === 'where' && isRootChannelFilter(path.slice(1)));
        }
        return direct(false);
    }
    // In a query builder the read must be the value of one parameter, `{ k: ctx.channelId }`,
    // and the condition must compare the channel alias's id with that parameter, `channel.id = :k`
    const key = path?.length === 1 && Node.isPropertyAssignment(read.getParent()) ? path[0] : undefined;
    if (!key) {
        return direct(false);
    }
    const isQueryBuilderFilter =
        (QUERY_BUILDER_WHERE.has(method) &&
            call.getArguments()[1] === arg &&
            isRootAliasChannelCondition(call, repositoryCall, key)) ||
        (QUERY_BUILDER_JOIN.test(method) && isRootChannelsJoinCondition(call, arg, repositoryCall, key));
    if (!isQueryBuilderFilter) {
        return direct(false);
    }
    return { isDirectFilter: true, joinPath: `${findRootAlias(call, repositoryCall) ?? '<alias>'}.channels` };
}

/**
 * True for `.innerJoin('product.channels', 'channel', 'channel.id = :channelId', { ... })` on a
 * query builder created with `createQueryBuilder('product')`, when the read is in the parameters.
 */
function isRootChannelsJoinCondition(
    joinCall: CallExpression,
    arg: Node,
    repositoryCall: CallExpression,
    key: string,
): boolean {
    const [property, alias, condition, params] = joinCall.getArguments();
    if (
        arg !== params ||
        !property ||
        !alias ||
        !condition ||
        !Node.isStringLiteral(property) ||
        !Node.isStringLiteral(alias) ||
        !Node.isStringLiteral(condition)
    ) {
        return false;
    }
    const rootAlias = findRootAlias(joinCall, repositoryCall);
    return (
        !!rootAlias &&
        property.getLiteralValue() === `${rootAlias}.channels` &&
        comparesAliasIdWithParameter(condition.getLiteralValue(), alias.getLiteralValue(), key)
    );
}

function findRootAlias(call: CallExpression, repositoryCall: CallExpression): string | undefined {
    for (let node: Node = call.getExpression(); node !== repositoryCall;) {
        if (Node.isCallExpression(node)) {
            const [first] = node.getArguments();
            if (
                lastName(node.getExpression().getText()) === 'createQueryBuilder' &&
                first &&
                Node.isStringLiteral(first)
            ) {
                return first.getLiteralValue();
            }
            node = node.getExpression();
        } else if (
            Node.isPropertyAccessExpression(node) ||
            Node.isNonNullExpression(node) ||
            Node.isParenthesizedExpression(node)
        ) {
            node = node.getExpression();
        } else {
            return undefined;
        }
    }
    return undefined;
}

/** True for `channel.id = :channelId` with alias `channel` and parameter `channelId`. */
function comparesAliasIdWithParameter(condition: string, alias: string, key: string): boolean {
    return new RegExp(`(^|[^\\w.])${escapeRegExp(alias)}\\.id\\s*=\\s*:${escapeRegExp(key)}\\b`).test(
        condition,
    );
}

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True for `.where('channel.id = :channelId', { ... })` on a query builder created with
 * `createQueryBuilder('product')` that joins `product.channels` as `channel`.
 */
function isRootAliasChannelCondition(
    whereCall: CallExpression,
    repositoryCall: CallExpression,
    key: string,
): boolean {
    const condition = whereCall.getArguments()[0];
    if (!condition || !Node.isStringLiteral(condition)) {
        return false;
    }
    let rootAlias: string | undefined;
    const joinAliases: string[] = [];
    for (let node: Node = whereCall.getExpression(); node !== repositoryCall;) {
        if (Node.isCallExpression(node)) {
            const method = lastName(node.getExpression().getText());
            const [first, second] = node.getArguments();
            if (method === 'createQueryBuilder' && first && Node.isStringLiteral(first)) {
                rootAlias = first.getLiteralValue();
            } else if (
                QUERY_BUILDER_JOIN.test(method) &&
                first &&
                second &&
                Node.isStringLiteral(first) &&
                Node.isStringLiteral(second)
            ) {
                joinAliases.push(`${first.getLiteralValue()}=>${second.getLiteralValue()}`);
            }
            node = node.getExpression();
        } else if (
            Node.isPropertyAccessExpression(node) ||
            Node.isNonNullExpression(node) ||
            Node.isParenthesizedExpression(node)
        ) {
            node = node.getExpression();
        } else {
            return false;
        }
    }
    if (!rootAlias) {
        return false;
    }
    const channelAliases = joinAliases
        .filter(j => j.startsWith(`${rootAlias}.channels=>`))
        .map(j => j.split('=>')[1]);
    const text = condition.getLiteralValue();
    return channelAliases.some(alias => comparesAliasIdWithParameter(text, alias, key));
}
