import {
    BinaryExpression,
    CallExpression,
    Expression,
    Node,
    Project,
    ResolutionHostFactory,
    SourceFile,
    SyntaxKind,
    ts,
    VariableDeclaration,
} from 'ts-morph';

import type { FindConfigDeclaration } from './vendure-config-ref.js';

const CORE = '@vendure/core';

/** Thrown when only the types can tell whether a variable is the `VendureConfig`. */
class NeedsTypesError extends Error {}

/**
 * Resolves imports as TypeScript does, but only those that lead to the project's own files, which
 * includes the packages of its workspace. The dependencies are left unresolved, so their types,
 * which are most of the work of opening a project, are not read.
 */
export const localModuleResolution: ResolutionHostFactory = (host, getCompilerOptions) => {
    const isLocal = (file: string | undefined) => !!file && !file.toLowerCase().includes('/node_modules/');
    return {
        resolveModuleNames: (names, containingFile, _reused, _redirected, _options, sourceFile) =>
            names.map((name, index) => {
                const module = ts.resolveModuleName(
                    name,
                    containingFile,
                    getCompilerOptions(),
                    host,
                    undefined,
                    undefined,
                    // An import can ask for the types that a package has for `import` or `require`.
                    sourceFile && ts.getModeForResolutionAtIndex(sourceFile, index),
                ).resolvedModule;
                if (!module || !isLocal(module.resolvedFileName)) {
                    return undefined;
                }
                if (name === CORE || name.startsWith(`${CORE}/`)) {
                    // A linked core is a dependency all the same. A path mapping can lead to anything.
                    if (!module.isExternalLibraryImport) {
                        throw new NeedsTypesError();
                    }
                    return undefined;
                }
                return module;
            }),
        resolveTypeReferenceDirectives: (names: Array<string | ts.FileReference>, containingFile) =>
            names.map(name => {
                const directive = ts.resolveTypeReferenceDirective(
                    typeof name === 'string' ? name : name.fileName,
                    containingFile,
                    getCompilerOptions(),
                    host,
                ).resolvedTypeReferenceDirective;
                return isLocal(directive?.resolvedFileName) ? directive : undefined;
            }),
    };
};

/**
 * What can give the name `VendureConfig` another meaning, or the type another name: a declaration
 * of the name, or an import or export of it under another one.
 */
const RENAMES_CONFIG_TYPE = new RegExp(
    [
        String.raw`\b(?:interface|type|class|enum|namespace|default)\s+VendureConfig\b`,
        String.raw`\bVendureConfig\s+as\b`,
        String.raw`\bas\s+VendureConfig\s*[,}]`,
        String.raw`=\s*\w+\.VendureConfig\b`,
    ].join('|'),
);

/**
 * Finds the config by its declaration, such as `const config: VendureConfig`, without the type
 * checker. It gives the same answer as the types do, and throws {@link NeedsTypesError} where it
 * cannot be sure of that.
 */
export function findConfigDeclarationBySyntax(project: Project): FindConfigDeclaration {
    for (const sourceFile of project.getSourceFiles()) {
        // A file in node_modules means that the project has a dependency's source among its own files.
        if (sourceFile.isInNodeModules() || RENAMES_CONFIG_TYPE.test(sourceFile.getFullText())) {
            throw new NeedsTypesError();
        }
    }
    return sourceFile => {
        // The type of a variable is only written as `VendureConfig` in a file that has the name.
        if (!sourceFile.getFullText().includes('VendureConfig')) {
            return undefined;
        }
        return sourceFile.getVariableDeclarations().find(isConfigDeclaration);
    };
}

function isConfigDeclaration(declaration: VariableDeclaration): boolean {
    // In JavaScript, a comment can declare the type.
    if (!/\.[cm]?tsx?$/.test(declaration.getSourceFile().getFilePath())) {
        throw new NeedsTypesError();
    }
    const type = declaration.getTypeNode();
    if (type) {
        if (type.getText() === 'VendureConfig' && importsConfigType(type.getSourceFile())) {
            return true;
        }
        if (OTHER_TYPES.has(type.getKind())) {
            return false;
        }
    } else if (Node.isIdentifier(declaration.getNameNode()) && isOtherValue(declaration.getInitializer())) {
        return false;
    }
    throw new NeedsTypesError();
}

function importsConfigType(sourceFile: SourceFile): boolean {
    return sourceFile
        .getImportDeclarations()
        .some(
            declaration =>
                declaration.getModuleSpecifierValue() === CORE &&
                declaration.getNamedImports().some(named => named.getName() === 'VendureConfig'),
        );
}

/** The annotations that cannot be the `VendureConfig` type. */
const OTHER_TYPES = new Set([
    SyntaxKind.StringKeyword,
    SyntaxKind.NumberKeyword,
    SyntaxKind.BooleanKeyword,
    SyntaxKind.AnyKeyword,
    SyntaxKind.UnknownKeyword,
    SyntaxKind.ArrayType,
    SyntaxKind.TupleType,
    SyntaxKind.LiteralType,
    SyntaxKind.TypeLiteral,
    SyntaxKind.FunctionType,
]);

/** The expressions whose type is never `VendureConfig`, whatever they contain. */
const OTHER_VALUES = new Set([
    SyntaxKind.StringLiteral,
    SyntaxKind.NoSubstitutionTemplateLiteral,
    SyntaxKind.TemplateExpression,
    SyntaxKind.NumericLiteral,
    SyntaxKind.TrueKeyword,
    SyntaxKind.FalseKeyword,
    SyntaxKind.NullKeyword,
    SyntaxKind.RegularExpressionLiteral,
    SyntaxKind.ObjectLiteralExpression,
    SyntaxKind.ArrayLiteralExpression,
    SyntaxKind.ArrowFunction,
    SyntaxKind.FunctionExpression,
    SyntaxKind.ClassExpression,
    SyntaxKind.PrefixUnaryExpression,
    SyntaxKind.TypeOfExpression,
]);

/** Whether the type of an initializer is certainly not `VendureConfig`. */
function isOtherValue(value: Expression | undefined): boolean {
    if (!value || OTHER_VALUES.has(value.getKind())) {
        return true;
    }
    if (Node.isParenthesizedExpression(value) || Node.isSatisfiesExpression(value)) {
        return isOtherValue(value.getExpression());
    }
    if (Node.isConditionalExpression(value)) {
        return isOtherValue(value.getWhenTrue()) && isOtherValue(value.getWhenFalse());
    }
    if (Node.isBinaryExpression(value)) {
        return isOtherBinaryValue(value);
    }
    if (Node.isPropertyAccessExpression(value)) {
        return value.getExpression().getText() === 'process.env';
    }
    return Node.isCallExpression(value) && (isParseCall(value) || isPathCall(value));
}

function isOtherBinaryValue(value: BinaryExpression): boolean {
    switch (value.getOperatorToken().getKind()) {
        case SyntaxKind.BarBarToken:
        case SyntaxKind.AmpersandAmpersandToken:
        case SyntaxKind.QuestionQuestionToken:
            return isOtherValue(value.getLeft()) && isOtherValue(value.getRight());
        case SyntaxKind.EqualsEqualsEqualsToken:
        case SyntaxKind.ExclamationEqualsEqualsToken:
        case SyntaxKind.EqualsEqualsToken:
        case SyntaxKind.ExclamationEqualsToken:
        case SyntaxKind.PlusToken:
            return true;
        default:
            return false;
    }
}

/** A call of a built-in function that a config reads environment variables with. */
function isParseCall(call: CallExpression): boolean {
    return /^(?:JSON\.parse|Number|String|Boolean|parseInt)$/.test(call.getExpression().getText());
}

/** A call such as `path.join()` or `fileURLToPath()`, which ES module configs find their directory with. */
function isPathCall(call: CallExpression): boolean {
    const callee = call.getExpression();
    const root = Node.isPropertyAccessExpression(callee) ? callee.getExpression() : callee;
    return call
        .getSourceFile()
        .getImportDeclarations()
        .some(
            declaration =>
                /^(?:node:)?(?:path|url)$/.test(declaration.getModuleSpecifierValue()) &&
                [
                    declaration.getDefaultImport(),
                    declaration.getNamespaceImport(),
                    ...declaration
                        .getNamedImports()
                        .map(named => named.getAliasNode() ?? named.getNameNode()),
                ].some(name => name?.getText() === root.getText()),
        );
}
