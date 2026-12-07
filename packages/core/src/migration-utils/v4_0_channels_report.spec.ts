import { describe, expect, it } from 'vitest';

import { groupPairs } from './v4_0_channels_report';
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
