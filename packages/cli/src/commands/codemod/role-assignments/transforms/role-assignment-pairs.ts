import { Node, ObjectLiteralExpression, SourceFile, SyntaxKind, Type } from 'ts-morph';

import { isDeclaredInCore } from '../../shared/core-symbols.js';
import { FlagCollector } from '../../shared/flag-collector.js';
import { Messages } from '../core-entities.js';

/**
 * Rewrites the `{ roleId, channelId }` pairs of the interim v4 API to the scope shape: a
 * `RoleAssignmentPair` of `@vendure/core` (as `RoleAssignmentService.assign()` and `remove()`
 * take them) becomes `{ roleId, scope: { storeId: <channelId>, sellerId: null } }`. The Store of
 * a Channel has the Channel's id, so the pair keeps granting the same access. A pair on the
 * default Channel becomes a pair in the default Channel's Store, not a global one: the channel id
 * is a runtime value, so the codemod cannot tell the default Channel apart. The role assignment
 * migration, which can, makes the grants on the default Channel global by default.
 *
 * Returns the number of rewritten pairs.
 */
export function transformRoleAssignmentPairs(sourceFile: SourceFile): number {
    let changes = 0;
    for (const object of findChannelIdPairs(sourceFile)) {
        const type = object.getContextualType()?.getNonNullableType();
        if (type && getTypeName(type) === 'RoleAssignmentPair' && isCoreType(type) && rewritePair(object)) {
            changes++;
        }
    }
    return changes;
}

/**
 * Flags the `{ roleId, channelId }` objects of a `RoleAssignmentInput` (the Admin API input):
 * its `scope` takes an `OwnerKind`, which the project's own generated types define.
 */
export function flagRoleAssignmentInputs(sourceFile: SourceFile, flags: FlagCollector) {
    for (const object of findChannelIdPairs(sourceFile)) {
        const type = object.getContextualType()?.getNonNullableType();
        const channelId = object.getProperty('channelId');
        if (type && channelId && getTypeName(type) === 'RoleAssignmentInput') {
            flags.add(channelId, Messages.RoleAssignmentInputChannelId);
        }
    }
}

function findChannelIdPairs(sourceFile: SourceFile): ObjectLiteralExpression[] {
    return sourceFile
        .getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)
        .filter(
            object =>
                !!object.getProperty('channelId') &&
                !!object.getProperty('roleId') &&
                !object.getProperty('scope'),
        );
}

function rewritePair(object: ObjectLiteralExpression): boolean {
    const property = object.getProperty('channelId');
    let value: string | undefined;
    if (Node.isPropertyAssignment(property)) {
        value = property.getInitializer()?.getText();
    } else if (Node.isShorthandPropertyAssignment(property)) {
        value = property.getName();
    }
    if (!property || value === undefined) {
        return false;
    }
    property.replaceWithText(`scope: { storeId: ${value}, sellerId: null }`);
    return true;
}

function getTypeName(type: Type): string | undefined {
    return (type.getAliasSymbol() ?? type.getSymbol())?.getName();
}

function isCoreType(type: Type): boolean {
    return isDeclaredInCore(type.getAliasSymbol() ?? type.getSymbol());
}
