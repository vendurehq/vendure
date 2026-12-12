import { describe, expect, it, vi } from 'vitest';

import { hasCompatibleCacheCapability } from './has-compatible-cache-capability';

class Strategy {
    get() {
        return undefined;
    }
    set() {
        return undefined;
    }
    delete() {
        return undefined;
    }
    invalidateTags() {
        return undefined;
    }
    prepareWrite() {
        return 'reservation';
    }
}

const coordinatedMethods = ['get', 'set', 'delete', 'invalidateTags'];
const compatible = (strategy: object) =>
    hasCompatibleCacheCapability(strategy, 'prepareWrite', coordinatedMethods);

describe('guarded cache capability inheritance', () => {
    it('requires a callable capability and accepts an explicit object strategy', () => {
        expect(compatible({ get: () => undefined })).toBe(false);
        expect(compatible({ get: () => undefined, prepareWrite: () => 'reservation' })).toBe(true);
    });

    it('preserves the capability on an unchanged subclass', () => {
        class Unchanged extends Strategy {}
        expect(compatible(new Unchanged())).toBe(true);
    });

    // #5859 — inherited permission must not silently bypass a storage or invalidation override.
    it.each(coordinatedMethods)('declines an inherited capability after overriding %s', method => {
        class Changed extends Strategy {}
        Object.defineProperty(Changed.prototype, method, { value: () => undefined });

        expect(compatible(new Changed())).toBe(false);
    });

    it('also detects instance-level method overrides', () => {
        const strategy = new Strategy();
        strategy.delete = () => undefined;

        expect(compatible(strategy)).toBe(false);
    });

    it('accepts an explicit capability override on an audited subclass', () => {
        class Changed extends Strategy {
            delete() {
                return undefined;
            }
        }
        class Audited extends Changed {
            prepareWrite() {
                return super.prepareWrite();
            }
        }

        expect(compatible(new Audited())).toBe(true);
    });

    it('preserves thin subclass and proxy instrumentation', () => {
        class Instrumented extends Strategy {}
        const strategy = new Proxy(new Instrumented(), {
            get(target, property, receiver) {
                const value = Reflect.get(target, property, receiver);
                return typeof value === 'function' ? value.bind(receiver) : value;
            },
        });

        expect(compatible(strategy)).toBe(true);
        expect(strategy.prepareWrite()).toBe('reservation');
    });

    it('does not fall through an explicitly disabled capability', () => {
        const strategy = new Strategy();
        Object.defineProperty(strategy, 'prepareWrite', { value: undefined });

        expect(compatible(strategy)).toBe(false);
    });

    it('does not invoke an accessor while inspecting method ownership', () => {
        const getter = vi.fn(() => () => 'reservation');
        const strategy = Object.defineProperty(new Strategy(), 'prepareWrite', { get: getter });

        expect(compatible(strategy)).toBe(false);
        expect(getter).not.toHaveBeenCalled();
    });
});
