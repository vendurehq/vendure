import { ID } from '@vendure/common/lib/shared-types';
import { describe, it } from 'vitest';

import { StoreRecord } from '../../common/types/common-types';
import { Store } from '../store/store.entity';

import { StoreRecordColumns } from './store-record-columns.decorator';

describe('StoreRecordColumns()', () => {
    // OSS-2096: the base entity of a single-table inheritance hierarchy is often abstract
    it('decorates an abstract class', () => {
        @StoreRecordColumns()
        abstract class BaseRecord implements StoreRecord {
            storeId: ID;
            store?: Store;
        }
    });

    it('does not decorate a class which is not a StoreRecord', () => {
        // @ts-expect-error there is no storeId
        @StoreRecordColumns()
        abstract class NotARecord {
            name: string;
        }
    });
});
