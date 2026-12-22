import { Identifier, Node, SourceFile, SyntaxKind } from 'ts-morph';

import { isCoreSymbol } from '../shared/core-symbols.js';

/**
 * The channel events and what replaces each one in v4. Their payloads change shape, so uses are
 * flagged, not renamed.
 */
export const CHANNEL_EVENT_REPLACEMENTS = new Map<string, string>([
    [
        'ChannelEvent',
        'ChannelEvent is replaced by StoreEvent, MarketEvent, SalesChannelEvent and CustomerPoolEvent. Likely StoreEvent.',
    ],
    [
        'ProductChannelEvent',
        'ProductChannelEvent is replaced by ProductStoreEvent(ctx, product, store, status: { before, after }), ' +
            'whose statuses are LISTED, PAUSED or NOT_LISTED. Likely ProductStoreEvent.',
    ],
    [
        'ProductVariantChannelEvent',
        'ProductVariantChannelEvent is replaced by ListingEvent, an entity event of the Listing with productVariant, store, ' +
            'seller and status: { before, after }. It also fires for the implicit Listings of a Store that lists the whole ' +
            'global catalog, whose Listing has no id. Likely ListingEvent.',
    ],
    [
        'ChangeChannelEvent',
        'ChangeChannelEvent is replaced by StoreAssignmentEvent for entities assigned to Stores, such as StockLocation; ' +
            'Customer links fire a StoreLinkEvent, and ShippingMethod changes a ShippingMethodEvent. Likely StoreAssignmentEvent.',
    ],
    [
        'AssetChannelEvent',
        'AssetChannelEvent is removed: assigning an Asset to a Channel, or removing it from one, publishes an AssetEvent of type "updated". Likely AssetEvent.',
    ],
    ['ChannelStockSettingsEvent', 'ChannelStockSettingsEvent is renamed. Likely StoreStockSettingsEvent.'],
    [
        'ChannelTaxCountryEvent',
        'ChannelTaxCountryEvent is replaced by MarketTaxSettingsEvent, which covers the tax country, pricesIncludeTax ' +
            'and the default tax zone. Likely MarketTaxSettingsEvent.',
    ],
]);

export const SETTINGS_SCOPE_REPLACEMENTS = new Map<string, string>([
    [
        'channel',
        'The settings store "channel" scope is replaced by "store", which throws in a global context. ' +
            'Likely SettingsStoreScopes.store.',
    ],
    [
        'userAndChannel',
        'The settings store "userAndChannel" scope is replaced by "userAndStore", which throws in a global context. ' +
            'Likely SettingsStoreScopes.userAndStore.',
    ],
]);

export interface ExtensionPointUse {
    node: Node;
    kind: 'event' | 'settingsScope';
    message: string;
}

/**
 * Finds uses of the channel event classes and of the settings store's channel scopes, both from
 * `@vendure/core`. Imports are not flagged; every other reference is, once per line.
 */
export function findChannelExtensionPoints(sourceFile: SourceFile): ExtensionPointUse[] {
    const uses: ExtensionPointUse[] = [];
    for (const identifier of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
        const name = identifier.getText();
        // Maps, so that a name such as `constructor` does not match Object.prototype
        const message = CHANNEL_EVENT_REPLACEMENTS.get(name);
        if (!message || isImportOrDeclarationName(identifier) || !isCoreSymbol(identifier)) {
            continue;
        }
        uses.push({ node: identifier, kind: 'event', message });
    }
    for (const access of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        const message = SETTINGS_SCOPE_REPLACEMENTS.get(access.getName());
        const receiver = access.getExpression();
        if (message && receiver.getText() === 'SettingsStoreScopes' && isCoreSymbol(receiver)) {
            uses.push({ node: access, kind: 'settingsScope', message });
        }
    }
    return uses;
}

function isImportOrDeclarationName(identifier: Identifier): boolean {
    const parent = identifier.getParent();
    return (
        Node.isImportSpecifier(parent) ||
        Node.isImportClause(parent) ||
        Node.isNamespaceImport(parent) ||
        Node.isExportSpecifier(parent) ||
        (Node.isClassDeclaration(parent) && parent.getNameNode() === identifier)
    );
}
