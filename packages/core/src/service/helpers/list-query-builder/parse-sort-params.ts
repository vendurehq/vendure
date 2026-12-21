import { Type } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { OrderByCondition } from 'typeorm';
import { DataSource } from 'typeorm/data-source/DataSource';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';

import { UserInputError } from '../../../common/error/errors';
import { NullOptionals, SortParameter } from '../../../common/types/common-types';
import {
    CustomFieldConfig,
    isLocalizedCustomFieldType,
    isNonListRelationCustomField,
} from '../../../config/custom-field/custom-field-types';
import { VendureEntity } from '../../../entity/base/base.entity';

import { escapeCalculatedColumnExpression, getColumnMetadata } from './connection-utils';
import { getCalculatedColumns } from './get-calculated-columns';

/**
 * Parses the provided SortParameter array against the metadata of the given entity, ensuring that only
 * valid fields are being sorted against. The output assumes
 * @param connection
 * @param entity
 * @param sortParams
 * @param customPropertyMap
 * @param entityAlias
 * @param customFields
 */
export function parseSortParams<T extends VendureEntity>(
    connection: DataSource,
    entity: Type<T>,
    sortParams?: NullOptionals<SortParameter<T>> | null,
    customPropertyMap?: { [name: string]: string },
    entityAlias?: string,
    customFields?: CustomFieldConfig[],
): OrderByCondition {
    if (!sortParams || Object.keys(sortParams).length === 0) {
        return {};
    }
    const { columns, translationColumns, alias: defaultAlias } = getColumnMetadata(connection, entity);
    const alias = entityAlias ?? defaultAlias;
    const calculatedColumns = getCalculatedColumns(entity);
    const output: OrderByCondition = {};
    for (const [key, order] of Object.entries(sortParams)) {
        const calculatedColumnDef = calculatedColumns.find(c => c.name === key);
        const matchingColumn = columns.find(c => c.propertyName === key);
        if (matchingColumn) {
            output[`${alias}.${matchingColumn.propertyPath}`] = order as any;
        } else if (translationColumns.find(c => c.propertyName === key)) {
            const translationsAlias = `${alias}__translations`;

            const pathParts = [translationsAlias];
            const customFieldType = customFields?.find(f => f.name === key)?.type;
            if (isLocalizedCustomFieldType(customFieldType)) {
                pathParts.push('customFields');
            }
            pathParts.push(key);
            output[pathParts.join('.')] = order as any;
        } else if (calculatedColumnDef) {
            const instruction = calculatedColumnDef.listQuery;
            if (instruction && instruction.expression) {
                // A simple `alias.property` path is left unescaped so that TypeORM can resolve
                // the alias and apply its own driver-specific escaping. Pre-escaping it would
                // prevent that resolution and fail when pagination requires a subquery.
                const isSimplePropertyPath = /^\w+(\.\w+)+$/.test(instruction.expression);
                const expression = isSimplePropertyPath
                    ? instruction.expression
                    : escapeCalculatedColumnExpression(connection, instruction.expression);
                output[expression] = order as any;
            }
        } else if (customPropertyMap?.[key]) {
            output[customPropertyMap[key]] = order as any;
        } else if (customFields?.some(f => f.name === key && isNonListRelationCustomField(f))) {
            // Non-list relation custom fields are sorted by their id column
            output[`${alias}.customFields.${key}Id`] = order as any;
        } else {
            throw new UserInputError('error.invalid-sort-field', {
                fieldName: key,
                validFields: [
                    ...getValidSortFields([...columns, ...translationColumns]),
                    ...calculatedColumns.map(c => c.name.toString()),
                ].join(', '),
            });
        }
    }
    return output;
}

function getValidSortFields(columns: ColumnMetadata[]): string[] {
    return unique(columns.map(c => c.propertyName));
}

/**
 * @description
 * The `orderBy` option of `ListQueryBuilder.build()` for a list read in pages. Without a sort in
 * the options, it is the given default order, which should end with the ID. With a sort, it adds
 * the ID as the last sort key, unless the sort names the ID already. Rows with the same value in a
 * sorted field then keep one order, so that a page does not shift between requests.
 *
 * @internal
 */
export function orderByWithIdLast<T extends VendureEntity>(
    sort: NullOptionals<SortParameter<T>> | null | undefined,
    defaultOrder: { [key: string]: 'ASC' | 'DESC' },
): { [key: string]: 'ASC' | 'DESC' } {
    const sortKeys = Object.entries(sort ?? {}).filter(([, direction]) => direction != null);
    if (sortKeys.length === 0) {
        return defaultOrder;
    }
    return sortKeys.some(([key]) => key === 'id') ? {} : { id: 'ASC' };
}
