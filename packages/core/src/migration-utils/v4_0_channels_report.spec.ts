import { describe, expect, it } from 'vitest';

import {
    groupPairs,
    predictMethodCopies,
    predictSharedStockLocations,
    ReportChannel,
} from './v4_0_channels_report';
import { chooseStockLocationOwner } from './v4_0_stock_location_owners';

const channel = (code: string, id = code) => ({ id, code });

describe('groupPairs()', () => {
    it('joins the pairs which share a Channel into one group, with the signals of each pair', () => {
        const [de, at, ch, web, app] = ['de', 'at', 'ch', 'web', 'app'].map(code => channel(code));
        expect(
            groupPairs([
                [de, at, 'de-at'],
                [web, app, 'web-app'],
                [ch, de, 'ch-de'],
            ]),
        ).toEqual([
            { codes: ['app', 'web'], signals: ['web-app'] },
            { codes: ['at', 'ch', 'de'], signals: ['de-at', 'ch-de'] },
        ]);
    });

    it('merges two groups which a later pair connects', () => {
        const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(code => channel(code));
        expect(
            groupPairs([
                [a, b, 'a-b'],
                [c, d, 'c-d'],
                [b, c, 'b-c'],
            ]),
        ).toEqual([{ codes: ['a', 'b', 'c', 'd'], signals: ['c-d', 'a-b', 'b-c'] }]);
    });

    it('returns no group for no pairs', () => {
        expect(groupPairs([])).toEqual([]);
    });
});

describe('chooseStockLocationOwner()', () => {
    const defaultChannel = channel('__default_channel__', '1');
    const de = channel('de', '2');
    const at = channel('at', '3');

    it('gives a location of one other Channel to that Channel', () => {
        expect(chooseStockLocationOwner([defaultChannel, de], defaultChannel)).toEqual({
            owner: de,
            shared: false,
        });
    });

    it('gives a shared location to the default Channel when it had it', () => {
        expect(chooseStockLocationOwner([defaultChannel, de, at], defaultChannel)).toEqual({
            owner: defaultChannel,
            shared: true,
        });
    });

    it('gives a shared location to the oldest Channel when the default Channel did not have it', () => {
        expect(chooseStockLocationOwner([at, de], defaultChannel)).toEqual({ owner: at, shared: true });
    });

    it('gives a location of no Channel to the default Channel', () => {
        expect(chooseStockLocationOwner([], defaultChannel)).toEqual({
            owner: defaultChannel,
            shared: false,
        });
    });
});

describe('the predictions of the Seller Channels', () => {
    const reportChannel = (code: string, id: string, createdAt: number): ReportChannel => ({
        id,
        code,
        createdAt,
        currencies: ['USD'],
        languages: ['en'],
        taxZoneId: null,
        pool: 'default',
    });
    const defaultChannel = reportChannel('__default_channel__', '1', 0);
    const seller = reportChannel('bobs-parts', '2', 1);
    const store = reportChannel('alices-wares', '3', 2);
    const sellerIds = new Set([seller.id]);

    it('counts a Seller Channel in a shared location, which the default Channel keeps', () => {
        expect(
            predictSharedStockLocations(
                new Map([['7', [defaultChannel, seller, store]]]),
                new Map([['7', 'Shared Warehouse']]),
                defaultChannel,
                sellerIds,
            ),
        ).toEqual([
            {
                id: '7',
                name: 'Shared Warehouse',
                ownerChannelCode: '__default_channel__',
                channelCodes: ['__default_channel__', 'alices-wares', 'bobs-parts'],
            },
        ]);
    });

    it('names the Seller as the owner of a shared location whose oldest Channel is a Seller Channel', () => {
        expect(
            predictSharedStockLocations(
                new Map([['7', [seller, store]]]),
                new Map(),
                defaultChannel,
                sellerIds,
            ),
        ).toEqual([
            {
                id: '7',
                name: '7',
                ownerChannelCode: 'Seller of bobs-parts',
                channelCodes: ['alices-wares', 'bobs-parts'],
            },
        ]);
    });

    it("lists the copy of a ShippingMethod for a Seller Channel as the Seller's", () => {
        expect(
            predictMethodCopies(
                'ShippingMethod',
                new Map([['4', [seller, store]]]),
                new Map([['4', 'standard']]),
                defaultChannel,
                sellerIds,
            ),
        ).toEqual([
            {
                entity: 'ShippingMethod',
                id: '4',
                name: 'standard',
                ownerChannelCode: 'Seller of bobs-parts',
                copyChannelCodes: ['alices-wares'],
            },
        ]);
    });

    it('lists the copy of a PaymentMethod for a Seller Channel by the Channel code', () => {
        expect(
            predictMethodCopies(
                'PaymentMethod',
                new Map([['1', [defaultChannel, seller]]]),
                new Map([['1', 'card']]),
                defaultChannel,
                sellerIds,
            ),
        ).toEqual([
            {
                entity: 'PaymentMethod',
                id: '1',
                name: 'card',
                ownerChannelCode: '__default_channel__',
                copyChannelCodes: ['bobs-parts'],
            },
        ]);
    });
});
