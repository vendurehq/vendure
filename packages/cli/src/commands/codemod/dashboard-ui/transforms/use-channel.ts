import { BindingElement, Node, SourceFile, SyntaxKind } from 'ts-morph';

import { TextEdit } from '../../shared/text-edits.js';

import { applyEditsAndFlags, PositionedFlag, TransformResult } from './apply-edits-and-flags.js';
import { isReferenceTo } from './is-reference-to.js';

/** The fields of the v3 `useChannel()` which `useScope()` has under another name or shape. */
export const ChannelHookMessages = {
    activeChannel:
        'activeChannel was removed in v4: useScope() returns store (id, code, defaultLanguageCode) and market ' +
        '(currencyCode, availableLanguageCodes, pricesIncludeTax, defaultTaxZone) instead. Both can be undefined.',
    channels:
        'channels was removed in v4: useScope() returns stores, whose items are the Stores loaded so far.',
    setActiveChannel:
        "setActiveChannel(id) was removed in v4: use setScope({ kind: 'STORE', storeId: id }) of useScope(). " +
        'The Store of a Channel has its id.',
    selectedChannelId:
        'selectedChannelId was removed in v4: use store?.id of useScope(). The Store of a Channel has its id.',
    selectedChannel:
        'selectedChannel was removed in v4: useScope() returns store and market instead. Both can be undefined.',
    setSelectedChannel:
        "setSelectedChannel(id) was removed in v4: use setScope({ kind: 'STORE', storeId: id }) of useScope(). " +
        'The Store of a Channel has its id.',
    wholeContext:
        'useScope() returns other fields than the v3 useChannel(): store and market instead of activeChannel, ' +
        'stores.items instead of channels, setScope() instead of setActiveChannel(), and refresh() instead of refreshChannels().',
} as const;

const FLAGGED_FIELDS = new Map<string, string>([
    ['activeChannel', ChannelHookMessages.activeChannel],
    ['channels', ChannelHookMessages.channels],
    ['setActiveChannel', ChannelHookMessages.setActiveChannel],
    // The names before Vendure 3.4.2
    ['selectedChannelId', ChannelHookMessages.selectedChannelId],
    ['selectedChannel', ChannelHookMessages.selectedChannel],
    ['setSelectedChannel', ChannelHookMessages.setSelectedChannel],
]);

/**
 * Renames `useChannel()` from `@vendure/dashboard` to `useScope()`, and its `refreshChannels` to
 * `refresh`. `isLoading` is the same. The other fields have no single replacement, so each use is
 * flagged.
 */
export function transformUseChannel(sourceFile: SourceFile): TransformResult {
    const edits: TextEdit[] = [];
    const flags: PositionedFlag[] = [];
    let changes = 0;

    const flagField = (name: string, node: Node) => {
        const message = FLAGGED_FIELDS.get(name);
        if (message) {
            flags.push({ position: node.getStart(), message });
        }
    };
    const planBinding = (element: BindingElement) => {
        const name = element.getPropertyNameNode()?.getText() ?? element.getName();
        if (element.getDotDotDotToken()) {
            flags.push({ position: element.getStart(), message: ChannelHookMessages.wholeContext });
        } else if (name === 'refreshChannels') {
            const nameNode = element.getPropertyNameNode();
            edits.push({
                start: element.getStart(),
                end: (nameNode ?? element.getNameNode()).getEnd(),
                text: nameNode ? 'refresh' : 'refresh: refreshChannels',
            });
        } else {
            flagField(name, element);
        }
    };
    /** Plans the uses of an expression which holds the result of the hook. */
    const planUse = (value: Node) => {
        const parent = value.getParent();
        if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === value) {
            const nameNode = parent.getNameNode();
            if (parent.getName() === 'refreshChannels') {
                edits.push({ start: nameNode.getStart(), end: nameNode.getEnd(), text: 'refresh' });
            } else {
                flagField(parent.getName(), nameNode);
            }
            return;
        }
        if (Node.isVariableDeclaration(parent) && parent.getInitializer() === value) {
            const target = parent.getNameNode();
            if (Node.isObjectBindingPattern(target)) {
                target.getElements().forEach(planBinding);
                return;
            }
            if (Node.isIdentifier(target)) {
                target
                    .findReferencesAsNodes()
                    .filter(reference => reference !== target && reference.getSourceFile() === sourceFile)
                    .forEach(planUse);
                return;
            }
        }
        if (!Node.isExpressionStatement(parent)) {
            flags.push({ position: value.getStart(), message: ChannelHookMessages.wholeContext });
        }
    };

    for (const declaration of sourceFile.getImportDeclarations()) {
        if (declaration.getModuleSpecifierValue() !== '@vendure/dashboard') {
            continue;
        }
        const specifiers = declaration.getNamedImports();
        const specifier = specifiers.find(item => item.getName() === 'useChannel');
        if (!specifier) {
            continue;
        }
        changes++;
        const alias = specifier.getAliasNode()?.getText();
        const localName = alias ?? 'useChannel';
        const nameNode = specifier.getNameNode();
        const next = specifier.getNextSiblingIfKind(SyntaxKind.CommaToken)?.getNextSibling();
        const previous = specifier.getPreviousSiblingIfKind(SyntaxKind.CommaToken);
        const hasUseScope = specifiers.some(item => item.getName() === 'useScope' && !item.getAliasNode());
        if (alias || !hasUseScope) {
            edits.push({ start: nameNode.getStart(), end: nameNode.getEnd(), text: 'useScope' });
        } else if (next) {
            edits.push({ start: specifier.getStart(), end: next.getStart(), text: '' });
        } else {
            edits.push({
                start: previous?.getStart() ?? specifier.getStart(),
                end: specifier.getEnd(),
                text: '',
            });
        }
        for (const identifier of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
            const parent = identifier.getParent();
            if (identifier.getText() !== localName || !isReferenceTo(identifier, specifier)) {
                continue;
            }
            const isCall = Node.isCallExpression(parent) && parent.getExpression() === identifier;
            if (!alias) {
                // The name of a property or an export stays, since other files may use it
                const text = Node.isShorthandPropertyAssignment(parent)
                    ? 'useChannel: useScope'
                    : Node.isExportSpecifier(parent) && !parent.getAliasNode()
                      ? 'useScope as useChannel'
                      : 'useScope';
                edits.push({ start: identifier.getStart(), end: identifier.getEnd(), text });
            }
            if (isCall) {
                changes++;
                planUse(parent);
            } else {
                flags.push({ position: identifier.getStart(), message: ChannelHookMessages.wholeContext });
            }
        }
    }
    return { changes, flagged: applyEditsAndFlags(sourceFile, edits, flags) };
}
