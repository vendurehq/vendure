import { describe, expect, it } from 'vitest';

import { OrderState } from '../../service/helpers/order-state-machine/order-state';

import { Transitions } from './types';
import { validateTransitionDefinition } from './validate-transition-definition';

describe('FSM validateTransitionDefinition()', () => {
    it('valid definition', () => {
        const valid: Transitions<'Start' | 'End'> = {
            Start: { to: ['End'] },
            End: { to: ['Start'] },
        };

        const result = validateTransitionDefinition(valid, 'Start');

        expect(result.valid).toBe(true);
    });

    it('valid complex definition', () => {
        const orderStateTransitions: Transitions<OrderState> = {
            Created: {
                to: ['AddingItems', 'Draft'],
            },
            Draft: {
                to: ['ArrangingPayment'],
            },
            AddingItems: {
                to: ['ArrangingPayment', 'Cancelled'],
            },
            ArrangingPayment: {
                to: ['PaymentAuthorized', 'PaymentSettled', 'AddingItems', 'Cancelled', 'Modifying'],
            },
            PaymentAuthorized: {
                to: ['PaymentSettled', 'Cancelled'],
            },
            PaymentSettled: {
                to: ['PartiallyDelivered', 'Delivered', 'PartiallyShipped', 'Shipped', 'Cancelled'],
            },
            PartiallyShipped: {
                to: ['Shipped', 'PartiallyDelivered', 'Cancelled'],
            },
            Shipped: {
                to: ['PartiallyDelivered', 'Delivered', 'Cancelled'],
            },
            PartiallyDelivered: {
                to: ['Delivered', 'Cancelled'],
            },
            Delivered: {
                to: ['Cancelled'],
            },
            ArrangingAdditionalPayment: {
                to: ['ArrangingPayment'],
            },
            Modifying: {
                to: ['ArrangingAdditionalPayment'],
            },
            Cancelled: {
                to: [],
            },
        };

        const result = validateTransitionDefinition(orderStateTransitions, 'Created');

        expect(result.valid).toBe(true);
    });

    it('invalid - unreachable state', () => {
        const valid: Transitions<'Start' | 'End' | 'Unreachable'> = {
            Start: { to: ['End'] },
            End: { to: ['Start'] },
            Unreachable: { to: [] },
        };

        const result = validateTransitionDefinition(valid, 'Start');

        expect(result.valid).toBe(true);
        expect(result.error).toBe('The following states are unreachable: Unreachable');
    });

    it('invalid - non-existent transition', () => {
        const valid: Transitions<'Start' | 'End' | 'Unreachable'> = {
            Start: { to: ['End'] },
            End: { to: ['Bad' as any] },
            Unreachable: { to: [] },
        };

        const result = validateTransitionDefinition(valid, 'Start');

        expect(result.valid).toBe(false);
        expect(result.error).toBe('The state "End" has a transition to an unknown state "Bad"');
    });

    it('invalid - non-existent transition from the last discovered state', () => {
        const invalid: Transitions<'Start' | 'End'> = {
            Start: { to: ['End'] },
            End: { to: ['Bad' as any] },
        };

        const result = validateTransitionDefinition(invalid, 'Start');

        expect(result.valid).toBe(false);
        expect(result.error).toBe('The state "End" has a transition to an unknown state "Bad"');
    });

    it('invalid - non-existent transition on a self-referencing state', () => {
        const invalid: Transitions<'Start'> = {
            Start: { to: ['Start', 'Bad' as any] },
        };

        const result = validateTransitionDefinition(invalid, 'Start');

        expect(result.valid).toBe(false);
        expect(result.error).toBe('The state "Start" has a transition to an unknown state "Bad"');
    });

    it('invalid - non-existent transition in a cyclic graph', () => {
        const invalid: Transitions<'A' | 'B' | 'C'> = {
            A: { to: ['B'] },
            B: { to: ['C'] },
            C: { to: ['A', 'Bad' as any] },
        };

        const result = validateTransitionDefinition(invalid, 'A');

        expect(result.valid).toBe(false);
        expect(result.error).toBe('The state "C" has a transition to an unknown state "Bad"');
    });

    it('invalid - non-existent transition among valid sibling transitions', () => {
        const invalid: Transitions<'Start' | 'A' | 'B'> = {
            Start: { to: ['A', 'B', 'Bad' as any] },
            A: { to: [] },
            B: { to: [] },
        };

        const result = validateTransitionDefinition(invalid, 'Start');

        expect(result.valid).toBe(false);
        expect(result.error).toBe('The state "Start" has a transition to an unknown state "Bad"');
    });

    it.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty'])(
        'invalid - transition to the inherited name "%s" that is not a defined state',
        name => {
            const invalid: Transitions<'Start' | 'End'> = {
                Start: { to: ['End'] },
                End: { to: [name as any] },
            };

            const result = validateTransitionDefinition(invalid, 'Start');

            expect(result.valid).toBe(false);
            expect(result.error).toBe(`The state "End" has a transition to an unknown state "${name}"`);
            expect(({} as any).reachable).toBeUndefined();
        },
    );

    it.each(['__proto__', 'constructor'])(
        'invalid - the inherited name "%s" is not a defined initial state',
        name => {
            const invalid: Transitions<'Start'> = {
                Start: { to: [] },
            };

            const result = validateTransitionDefinition(invalid, name as any);

            expect(result.valid).toBe(false);
            expect(result.error).toBe(`The initial state "${name}" is not defined`);
        },
    );

    it('valid - states named like Object.prototype members when explicitly defined', () => {
        const valid: Transitions<'Start' | 'constructor' | 'toString' | 'hasOwnProperty'> = {
            Start: { to: ['constructor'] },
            constructor: { to: ['toString'] },
            toString: { to: ['hasOwnProperty'] },
            hasOwnProperty: { to: ['Start'] },
        };

        const result = validateTransitionDefinition(valid, 'Start');

        expect(result.valid).toBe(true);
        expect(result.error).toBeUndefined();
    });

    it('valid - a state named "__proto__" when explicitly defined', () => {
        // JSON.parse creates "__proto__" as an own property instead of setting the prototype
        const valid: Transitions<'Start' | '__proto__'> = JSON.parse(
            '{ "Start": { "to": ["__proto__"] }, "__proto__": { "to": ["Start"] } }',
        );

        const result = validateTransitionDefinition(valid, 'Start');

        expect(result.valid).toBe(true);
        expect(result.error).toBeUndefined();
        expect(({} as any).reachable).toBeUndefined();
    });

    it('valid - self-referencing and cyclic transitions', () => {
        const valid: Transitions<'A' | 'B' | 'C'> = {
            A: { to: ['A', 'B'] },
            B: { to: ['C'] },
            C: { to: ['A', 'C'] },
        };

        const result = validateTransitionDefinition(valid, 'A');

        expect(result.valid).toBe(true);
        expect(result.error).toBeUndefined();
    });

    it('invalid - missing initial state', () => {
        const valid: Transitions<'Start' | 'End' | 'Unreachable'> = {
            Start: { to: ['End'] },
            End: { to: ['Start'] },
            Unreachable: { to: [] },
        };

        const result = validateTransitionDefinition(valid, 'Created' as any);

        expect(result.valid).toBe(false);
        expect(result.error).toBe('The initial state "Created" is not defined');
    });
});
