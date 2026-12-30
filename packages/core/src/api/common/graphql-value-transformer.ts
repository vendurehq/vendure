import {
    ASTVisitor,
    DocumentNode,
    getNamedType,
    GraphQLField,
    GraphQLInputObjectType,
    GraphQLNamedType,
    GraphQLSchema,
    isInputObjectType,
    isListType,
    isNonNullType,
    isObjectType,
    Kind,
    OperationDefinitionNode,
    TypeInfo,
    visit,
    visitWithTypeInfo,
} from 'graphql';

export type TypeTree = {
    operation: TypeTreeNode;
    fragments: { [name: string]: TypeTreeNode };
};

/**
 * Represents a GraphQLNamedType which pertains to an input variables object or an output.
 * Used when traversing the data object in order to provide the type for the field
 * being visited.
 */
export type TypeTreeNode = {
    type: GraphQLNamedType | undefined;
    /**
     * The type of the object which this field belongs to. Only set for output fields.
     */
    parentType?: GraphQLNamedType;
    parent: TypeTreeNode | TypeTree;
    isList: boolean;
    fragmentRefs: string[];
    children: { [name: string]: TypeTreeNode };
};

/**
 * This class is used to transform the values of input variables or an output object.
 */
export class GraphqlValueTransformer {
    private outputCache = new WeakMap<OperationDefinitionNode, TypeTree>();
    private argumentCache = new WeakMap<GraphQLField<unknown, unknown>, TypeTree>();
    constructor(private schema: GraphQLSchema) {}

    /**
     * Transforms the values in the `data` object into the return value of the `visitorFn`.
     */
    transformValues(
        typeTree: TypeTree,
        data: Record<string, unknown>,
        visitorFn: (value: any, type: GraphQLNamedType, parentType?: GraphQLNamedType) => any,
    ) {
        this.traverse(data, (key, value, path) => {
            const { node, enclosingNode } = this.getTypeNodeByPath(typeTree, path);
            const type = (node && node.type) as GraphQLNamedType;
            // A field in a fragment on an interface has the interface as its `parentType`. The object
            // type of the enclosing field is more exact.
            const parentType =
                !isObjectType(node?.parentType) && isObjectType(enclosingNode?.type)
                    ? enclosingNode.type
                    : node?.parentType;
            return visitorFn(value, type, parentType);
        });
    }

    /**
     * Constructs a tree of TypeTreeNodes for the output of the given operation of the document.
     */
    getOutputTypeTree(document: DocumentNode, operation: OperationDefinitionNode): TypeTree {
        const cached = this.outputCache.get(operation);
        if (cached) {
            return cached;
        }
        const typeInfo = new TypeInfo(this.schema);
        const typeTree: TypeTree = {
            operation: {} as any,
            fragments: {},
        };
        const rootNode: TypeTreeNode = {
            type: undefined,
            isList: false,
            parent: typeTree,
            fragmentRefs: [],
            children: this.createChildren(),
        };
        typeTree.operation = rootNode;
        let currentNode = rootNode;
        const visitor: ASTVisitor = {
            enter: node => {
                const type = typeInfo.getType();
                const fieldDef = typeInfo.getFieldDef();
                if (node.kind === 'Field') {
                    const newNode: TypeTreeNode = {
                        type: (type && getNamedType(type)) || undefined,
                        parentType: typeInfo.getParentType() ?? undefined,
                        isList: this.isList(type),
                        fragmentRefs: [],
                        parent: currentNode,
                        children: this.createChildren(),
                    };
                    // A selection can contain the same field more than once, for example in several
                    // inline fragments of a union. The sub-fields of the earlier selection stay in the
                    // tree. `type` and `parentType` come from the last selection, also when the
                    // branches of a union select different types with the same key.
                    const key = node.alias?.value ?? node.name.value;
                    const existingNode = currentNode.children[key];
                    if (existingNode) {
                        newNode.children = existingNode.children;
                        newNode.fragmentRefs = existingNode.fragmentRefs;
                    }
                    currentNode.children[key] = newNode;
                    currentNode = newNode;
                }
                if (node.kind === 'FragmentSpread') {
                    currentNode.fragmentRefs.push(node.name.value);
                }
                if (node.kind === 'FragmentDefinition') {
                    const rootFragmentNode: TypeTreeNode = {
                        type: undefined,
                        isList: false,
                        fragmentRefs: [],
                        parent: typeTree,
                        children: this.createChildren(),
                    };
                    currentNode = rootFragmentNode;
                    typeTree.fragments[node.name.value] = rootFragmentNode;
                }
            },
            leave: node => {
                if (node.kind === 'Field') {
                    if (!this.isTypeTree(currentNode.parent)) {
                        currentNode = currentNode.parent;
                    }
                }
                if (node.kind === 'FragmentDefinition') {
                    currentNode = rootNode;
                }
            },
        };
        for (const definition of document.definitions) {
            // Other operations in the document can use the same keys for different types.
            if (definition.kind === Kind.OPERATION_DEFINITION && definition !== operation) {
                continue;
            }
            visit(definition, visitWithTypeInfo(typeInfo, visitor));
        }
        this.outputCache.set(operation, typeTree);
        return typeTree;
    }

    /**
     * Constructs a tree of TypeTreeNodes for the arguments of a field, keyed by argument name.
     */
    getArgumentTypeTree(field: GraphQLField<unknown, unknown>): TypeTree {
        const cached = this.argumentCache.get(field);
        if (cached) {
            return cached;
        }
        const typeTree: TypeTree = {
            operation: {} as any,
            fragments: {},
        };
        const rootNode: TypeTreeNode = {
            type: undefined,
            isList: false,
            parent: typeTree,
            fragmentRefs: [],
            children: this.createChildren(),
        };
        typeTree.operation = rootNode;
        for (const arg of field.args) {
            const inputType = getNamedType(arg.type);
            const argNode: TypeTreeNode = {
                type: inputType,
                isList: this.isList(arg.type),
                parent: rootNode,
                fragmentRefs: [],
                children: this.createChildren(),
            };
            if (isInputObjectType(inputType)) {
                argNode.children = this.getChildrenTreeNodes(inputType, argNode);
            }
            rootNode.children[arg.name] = argNode;
        }
        this.argumentCache.set(field, typeTree);
        return typeTree;
    }

    private getChildrenTreeNodes(
        inputType: GraphQLInputObjectType,
        parent: TypeTreeNode,
        ancestors: ReadonlySet<GraphQLInputObjectType> = new Set([inputType]),
        depth = 0,
    ): { [name: string]: TypeTreeNode } {
        if (depth > 3) return this.createChildren();

        return Object.entries(inputType.getFields()).reduce(
            (result, [key, field]) => {
                const namedType = getNamedType(field.type);
                const child: TypeTreeNode = {
                    type: namedType,
                    isList: this.isList(field.type),
                    parent,
                    fragmentRefs: [],
                    children: this.createChildren(),
                };
                if (isInputObjectType(namedType)) {
                    // `ancestors` holds the input types on the path from the argument to this field.
                    // `depth` counts the fields on that path whose type was already in `ancestors`, and
                    // this method returns no children once `depth` exceeds 3. Input types can reference
                    // themselves or each other, as filter types do through `_and` and `_or`. Without the
                    // limit, expanding them recurses until the stack overflows. `getArgumentTypeTree()`
                    // builds the tree for every argument of the field, including arguments the client
                    // does not send, so the overflow would happen on every call. An ID nested deeper
                    // than the limit reaches the resolver encoded.
                    const isRepeat = ancestors.has(namedType);
                    child.children = this.getChildrenTreeNodes(
                        namedType,
                        child,
                        isRepeat ? ancestors : new Set([...ancestors, namedType]),
                        isRepeat ? depth + 1 : depth,
                    );
                }
                result[key] = child;
                return result;
            },
            {} as { [name: string]: TypeTreeNode },
        );
    }

    /**
     * The keys come from the client, so the object has no prototype. Otherwise a key such as
     * `constructor` would find an inherited property.
     */
    private createChildren(): { [name: string]: TypeTreeNode } {
        return Object.create(null);
    }

    private isList(t: any): boolean {
        return isListType(t) || (isNonNullType(t) && isListType(t.ofType));
    }

    private deepMergeChildren(
        target: { [name: string]: TypeTreeNode },
        source: { [name: string]: TypeTreeNode },
    ): { [name: string]: TypeTreeNode } {
        const merged = Object.assign(this.createChildren(), target);
        for (const key in source) {
            if (merged[key]) {
                // The node can belong to a fragment that other fields use too, so change a copy
                merged[key] = { ...merged[key] };
                // If the key already exists, merge recursively
                if (source[key].children && Object.keys(source[key].children).length > 0) {
                    merged[key].children = this.deepMergeChildren(merged[key].children, source[key].children);
                }
                // Merge fragmentRefs from both nodes, avoiding duplicates
                if (source[key].fragmentRefs && source[key].fragmentRefs.length > 0) {
                    const existingRefs = new Set(merged[key].fragmentRefs);
                    const newRefs = source[key].fragmentRefs.filter(ref => !existingRefs.has(ref));
                    if (newRefs.length > 0) {
                        merged[key].fragmentRefs = [...merged[key].fragmentRefs, ...newRefs];
                    }
                }
            } else {
                merged[key] = source[key];
            }
        }
        return merged;
    }

    /**
     * Returns the node of the field at the given path, and the node of the field which encloses it.
     */
    private getTypeNodeByPath(
        typeTree: TypeTree,
        path: Array<string | number>,
    ): { node?: TypeTreeNode; enclosingNode?: TypeTreeNode } {
        let targetNode: TypeTreeNode | undefined = typeTree.operation;
        let enclosingNode: TypeTreeNode | undefined;
        for (const segment of path) {
            if (Number.isNaN(Number.parseInt(segment as string, 10))) {
                enclosingNode = targetNode;
                if (targetNode) {
                    let children: { [name: string]: TypeTreeNode } = targetNode.children;
                    if (targetNode.fragmentRefs.length) {
                        const fragmentRefs = targetNode.fragmentRefs.slice();
                        while (fragmentRefs.length) {
                            const ref = fragmentRefs.pop();
                            if (ref) {
                                const fragment = typeTree.fragments[ref];
                                if (fragment) {
                                    // Deeply merge the children
                                    children = this.deepMergeChildren(children, fragment.children);
                                    if (fragment.fragmentRefs) {
                                        fragmentRefs.push(...fragment.fragmentRefs);
                                    }
                                }
                            }
                        }
                    }
                    targetNode = children[segment];
                }
            }
        }
        return { node: targetNode, enclosingNode };
    }

    private traverse(
        o: { [key: string]: any },
        visitorFn: (key: string, value: any, path: Array<string | number>) => any,
        path: Array<string | number> = [],
    ) {
        for (const key of Object.keys(o)) {
            path.push(key);
            o[key] = visitorFn(key, o[key], path);
            if (o[key] !== null && typeof o[key] === 'object') {
                this.traverse(o[key], visitorFn, path);
            }
            path.pop();
        }
    }

    private isTypeTree(input: TypeTree | TypeTreeNode): input is TypeTree {
        return input.hasOwnProperty('fragments');
    }
}
