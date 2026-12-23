import { JsxAttribute, JsxElement, JsxSelfClosingElement, Node, SourceFile, SyntaxKind } from 'ts-morph';

import { TextEdit } from '../../shared/text-edits.js';

import { applyEditsAndFlags, PositionedFlag, TransformResult } from './apply-edits-and-flags.js';
import { isReferenceTo } from './is-reference-to.js';

const REMOVED_COMPONENTS = new Set(['PageActionBarLeft', 'PageActionBarRight']);

const REMOVED_MESSAGE =
    'PageActionBarLeft and PageActionBarRight were removed in v4: put their children directly in PageActionBar, ' +
    'and pass dropdownMenuItems to PageActionBar.';

/**
 * Removes `PageActionBarLeft` and `PageActionBarRight` of `@vendure/dashboard` around their
 * children, and moves the `dropdownMenuItems` to the `PageActionBar`. `PageActionBar` finds only the
 * `ActionBarItem`s which are its direct children, so an element whose children cannot be put there
 * is flagged instead.
 */
export function transformPageActionBar(sourceFile: SourceFile): TransformResult {
    const localNames = new Map<string, string>();
    const specifiers = sourceFile
        .getImportDeclarations()
        .filter(declaration => declaration.getModuleSpecifierValue() === '@vendure/dashboard')
        .flatMap(declaration => declaration.getNamedImports());
    for (const specifier of specifiers) {
        localNames.set(specifier.getAliasNode()?.getText() ?? specifier.getName(), specifier.getName());
    }
    const isRemoved = (name: string) => REMOVED_COMPONENTS.has(localNames.get(name) ?? '');
    if (![...localNames.keys()].some(isRemoved)) {
        return { changes: 0, flagged: 0 };
    }

    const edits: TextEdit[] = [];
    const flags: PositionedFlag[] = [];
    const keptNames = new Set<string>();
    const barsWithItems = new Set<Node>();
    let changes = 0;

    for (const identifier of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
        const name = identifier.getText();
        const tag = identifier.getParent();
        if (
            !isRemoved(name) ||
            Node.isJsxClosingElement(tag) ||
            !specifiers.some(specifier => isReferenceTo(identifier, specifier))
        ) {
            continue;
        }
        const element = Node.isJsxOpeningElement(tag) ? tag.getParent() : tag;
        const planned =
            Node.isJsxElement(element) || Node.isJsxSelfClosingElement(element)
                ? planUnwrap(element, barsWithItems, tagName => localNames.get(tagName) === 'PageActionBar')
                : undefined;
        if (planned) {
            changes++;
            edits.push(...planned);
        } else {
            keptNames.add(name);
            flags.push({ position: identifier.getStart(), message: REMOVED_MESSAGE });
        }
    }
    const flagged = applyEditsAndFlags(sourceFile, edits, flags);
    for (const specifier of sourceFile
        .getImportDeclarations()
        .filter(declaration => declaration.getModuleSpecifierValue() === '@vendure/dashboard')
        .flatMap(declaration => declaration.getNamedImports())) {
        const name = specifier.getAliasNode()?.getText() ?? specifier.getName();
        if (isRemoved(name) && !keptNames.has(name)) {
            const declaration = specifier.getImportDeclaration();
            specifier.remove();
            if (!declaration.getNamedImports().length && !declaration.getDefaultImport()) {
                declaration.remove();
            }
        }
    }
    return { changes, flagged };
}

/** The edits which leave only the children of the element, or undefined when they have no place. */
function planUnwrap(
    element: JsxElement | JsxSelfClosingElement,
    barsWithItems: Set<Node>,
    isPageActionBar: (tagName: string) => boolean,
): TextEdit[] | undefined {
    const opening = Node.isJsxElement(element) ? element.getOpeningElement() : element;
    const parent = element.getParent();
    const isChild = Node.isJsxElement(parent) || Node.isJsxFragment(parent);
    const edits: TextEdit[] = [];

    const [items, ...otherAttributes] = opening.getAttributes();
    if (items) {
        const bar = Node.isJsxElement(parent) ? parent.getOpeningElement() : undefined;
        if (
            otherAttributes.length ||
            !Node.isJsxAttribute(items) ||
            items.getNameNode().getText() !== 'dropdownMenuItems' ||
            !bar ||
            !isPageActionBar(bar.getTagNameNode().getText()) ||
            barsWithItems.has(bar) ||
            bar.getAttributes().some(attribute => !isOtherAttribute(attribute))
        ) {
            return undefined;
        }
        barsWithItems.add(bar);
        const end = bar.getTagNameNode().getEnd();
        edits.push({ start: end, end, text: ` ${items.getText()}` });
    }
    if (!Node.isJsxElement(element)) {
        return isChild
            ? [...edits, { start: element.getStart(), end: element.getEnd(), text: '' }]
            : undefined;
    }
    const closing = element.getClosingElement();
    if (isChild) {
        return [...edits, removeTag(opening), removeTag(closing)];
    }
    // `{canSave && <PageActionBarRight><Save /></PageActionBarRight>}`: one element takes its place
    const children = element
        .getJsxChildren()
        .filter(child => !Node.isJsxText(child) || child.getText().trim() !== '');
    const [onlyChild] = children;
    if (children.length !== 1 || !(Node.isJsxElement(onlyChild) || Node.isJsxSelfClosingElement(onlyChild))) {
        return undefined;
    }
    return [
        ...edits,
        { start: opening.getStart(), end: onlyChild.getStart(), text: '' },
        { start: onlyChild.getEnd(), end: closing.getEnd(), text: '' },
    ];
}

/** True for an attribute which cannot set `dropdownMenuItems`. */
function isOtherAttribute(attribute: Node): attribute is JsxAttribute {
    return Node.isJsxAttribute(attribute) && attribute.getNameNode().getText() !== 'dropdownMenuItems';
}

/** Removes the tag, and its line when there is nothing else on it. */
function removeTag(tag: Node): TextEdit {
    const text = tag.getSourceFile().getFullText();
    const lineStart = text.lastIndexOf('\n', tag.getStart() - 1) + 1;
    const lineEnd = text.indexOf('\n', tag.getEnd());
    const isAlone =
        lineEnd !== -1 &&
        !text.slice(lineStart, tag.getStart()).trim() &&
        !text.slice(tag.getEnd(), lineEnd).trim();
    return isAlone
        ? { start: lineStart, end: lineEnd + 1, text: '' }
        : { start: tag.getStart(), end: tag.getEnd(), text: '' };
}
