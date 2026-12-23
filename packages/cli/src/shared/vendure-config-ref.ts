import path from 'node:path';
import {
    Node,
    ObjectLiteralExpression,
    Project,
    SourceFile,
    SyntaxKind,
    VariableDeclaration,
} from 'ts-morph';

/** Thrown by {@link VendureConfigRef} when no file of the project declares a `VendureConfig`. */
export class VendureConfigNotDeclaredError extends Error {
    constructor() {
        super(
            'Could not find the VendureConfig declaration in your project. ' +
                'Annotate the exported config: "export const config: VendureConfig = { ... }".',
        );
        this.name = 'VendureConfigNotDeclaredError';
    }
}

/** Finds the first top-level variable of a file that is a `VendureConfig`. */
export type FindConfigDeclaration = (sourceFile: SourceFile) => VariableDeclaration | undefined;

/** Asks the type checker, so the project must have its dependencies resolved. */
const findConfigDeclarationByType: FindConfigDeclaration = sourceFile =>
    sourceFile.getVariableDeclarations().find(v => v.getType().getText(v) === 'VendureConfig');

export class VendureConfigRef {
    readonly sourceFile: SourceFile;
    readonly configObject: ObjectLiteralExpression;
    private readonly declaration: VariableDeclaration | undefined;

    constructor(
        private project: Project,
        configFilePath?: string,
        findDeclaration: FindConfigDeclaration = findConfigDeclarationByType,
    ) {
        if (configFilePath) {
            const sourceFile = project.getSourceFile(sf => sf.getFilePath().endsWith(configFilePath));
            if (!sourceFile) {
                throw new Error(`Could not find a config file at "${configFilePath}"`);
            }
            this.sourceFile = sourceFile;
        } else {
            const sourceFiles = project.getSourceFiles().filter(sf => !!findDeclaration(sf));
            if (sourceFiles.length > 1) {
                throw new Error(
                    `Multiple Vendure config files found. Please specify which one to use with the --config flag:\n` +
                        sourceFiles.map(sf => `  - ${sf.getFilePath()}`).join('\n'),
                );
            }
            if (sourceFiles.length === 0) {
                throw new VendureConfigNotDeclaredError();
            }
            this.sourceFile = sourceFiles[0];
        }

        this.declaration = findDeclaration(this.sourceFile);
        this.configObject = this.declaration
            ?.getChildren()
            .find(Node.isObjectLiteralExpression) as ObjectLiteralExpression;
    }

    getPathRelativeToProjectRoot() {
        return path.relative(
            this.project.getRootDirectories()[0]?.getPath() ?? '',
            this.sourceFile.getFilePath(),
        );
    }

    getConfigObjectVariableName() {
        return this.declaration?.getName();
    }

    getPluginsArray() {
        return this.configObject
            .getProperty('plugins')
            ?.getFirstChildByKind(SyntaxKind.ArrayLiteralExpression);
    }

    addToPluginsArray(text: string) {
        this.getPluginsArray()?.addElement(text).formatText();
    }
}
