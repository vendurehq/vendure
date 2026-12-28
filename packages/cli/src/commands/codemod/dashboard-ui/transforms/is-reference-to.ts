import { Identifier, ImportSpecifier, Node } from 'ts-morph';

/** True if the identifier refers to the import, and not to a property or variable of the same name. */
export function isReferenceTo(identifier: Identifier, specifier: ImportSpecifier): boolean {
    const parent = identifier.getParent();
    if (Node.isImportSpecifier(parent)) {
        return false;
    }
    // The symbol of these two is the exported name and the property, not the import
    const symbol = Node.isExportSpecifier(parent)
        ? parent.getLocalTargetSymbol()
        : Node.isShorthandPropertyAssignment(parent)
          ? parent.getValueSymbol()
          : identifier.getSymbol();
    return !!symbol?.getDeclarations().includes(specifier);
}
