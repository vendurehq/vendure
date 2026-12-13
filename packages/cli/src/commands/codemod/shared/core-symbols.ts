import { Symbol as MorphSymbol, Node, Type } from 'ts-morph';

const VENDURE_CORE_PATH = /[\\/](@vendure[\\/]core|packages[\\/]core[\\/](?:src|dist))[\\/]/;
const VENDURE_COMMON_PATH = /[\\/](@vendure[\\/]common|packages[\\/]common[\\/](?:src|lib))[\\/]/;

/**
 * True if the symbol is declared in `@vendure/core`, either the published package or the core
 * source in the Vendure repository. A project's own class with a core name is not matched.
 */
export function isDeclaredInCore(symbol: MorphSymbol | undefined): boolean {
    return !!symbol
        ?.getDeclarations()
        .some(declaration => VENDURE_CORE_PATH.test(declaration.getSourceFile().getFilePath()));
}

/**
 * True if the symbol is declared in `@vendure/core` or `@vendure/common`, which holds the
 * generated GraphQL types such as `CurrentUser`.
 */
export function isDeclaredInVendure(symbol: MorphSymbol | undefined): boolean {
    return (
        isDeclaredInCore(symbol) ||
        !!symbol
            ?.getDeclarations()
            .some(declaration => VENDURE_COMMON_PATH.test(declaration.getSourceFile().getFilePath()))
    );
}

/**
 * Returns the name of the class or type if it is declared in `@vendure/core`.
 */
export function getCoreSymbolName(type: Type): string | undefined {
    const nonNullable = type.getNonNullableType();
    const symbol = nonNullable.getSymbol() ?? nonNullable.getAliasSymbol();
    return symbol && isDeclaredInCore(symbol) ? symbol.getName() : undefined;
}

/**
 * True if the identifier refers to a symbol declared in `@vendure/core`, following imports.
 */
export function isCoreSymbol(node: Node): boolean {
    return isDeclaredInCore(resolvedSymbol(node)) || unresolvedCoreName(node) !== undefined;
}

/**
 * The declared name of the `@vendure/core` symbol the identifier refers to, following imports, so
 * `RC` in `import { RequestContext as RC }` gives `RequestContext`.
 */
export function coreSymbolName(node: Node): string | undefined {
    const symbol = resolvedSymbol(node);
    return symbol && isDeclaredInCore(symbol) ? symbol.getName() : unresolvedCoreName(node);
}

/**
 * The imported name of a symbol that is imported from `@vendure/core` but does not resolve, which
 * happens in a project that upgraded its packages before running the codemod: the v4 core no
 * longer declares what the v3 code imports, such as `ChannelAware`. A name that resolves to a
 * declaration is never matched here.
 */
function unresolvedCoreName(node: Node): string | undefined {
    const symbol = node.getSymbol();
    if (!symbol?.isAlias()) {
        return undefined;
    }
    const target = symbol.getAliasedSymbol();
    if (target?.getDeclarations().length) {
        return undefined;
    }
    for (const declaration of symbol.getDeclarations()) {
        const importDeclaration = Node.isImportSpecifier(declaration)
            ? declaration.getImportDeclaration()
            : undefined;
        // The package must resolve itself: an uninstalled package says nothing about its names
        if (
            Node.isImportSpecifier(declaration) &&
            importDeclaration?.getModuleSpecifierValue() === '@vendure/core' &&
            importDeclaration.getModuleSpecifierSourceFile()
        ) {
            return declaration.getName();
        }
    }
    return undefined;
}

function resolvedSymbol(node: Node) {
    const symbol = node.getSymbol();
    return symbol?.isAlias() ? (symbol.getAliasedSymbol() ?? symbol) : symbol;
}
