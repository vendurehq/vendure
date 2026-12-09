import { LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { SearchItem } from '../entities/search-item.entity';

import { dedupeByKey, SYNTHETIC_VARIANT_ID } from './index-item-utils';

describe('dedupeByKey()', () => {
    const key: Array<keyof SearchItem> = ['productId', 'productVariantId', 'languageCode'];

    it('returns an empty array for empty input', () => {
        expect(dedupeByKey<SearchItem>([], key)).toEqual([]);
    });

    it('keeps rows with distinct keys', () => {
        const rows = [
            new SearchItem({ productId: 1, productVariantId: 1, languageCode: LanguageCode.en }),
            new SearchItem({ productId: 1, productVariantId: 2, languageCode: LanguageCode.en }),
            new SearchItem({ productId: 1, productVariantId: 1, languageCode: LanguageCode.de }),
        ];

        expect(dedupeByKey(rows, key)).toEqual(rows);
    });

    it('keeps only the last occurrence of a duplicated key', () => {
        const first = new SearchItem({
            productId: 1,
            productVariantId: 1,
            languageCode: LanguageCode.en,
            productName: 'stale',
        });
        const second = new SearchItem({
            productId: 1,
            productVariantId: 1,
            languageCode: LanguageCode.en,
            productName: 'fresh',
        });

        expect(dedupeByKey([first, second], key)).toEqual([second]);
    });

    it('keeps the rows of two Products without variants apart', () => {
        const productA = new SearchItem({
            productId: 1,
            productVariantId: SYNTHETIC_VARIANT_ID,
            languageCode: LanguageCode.en,
        });
        const productB = new SearchItem({
            productId: 2,
            productVariantId: SYNTHETIC_VARIANT_ID,
            languageCode: LanguageCode.en,
        });

        expect(dedupeByKey([productA, productB], key)).toEqual([productA, productB]);
    });
});
