import { Transitions } from './types';

type ValidationResult = { reachable: boolean };

function hasOwn(obj: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * This function validates a finite state machine transition graph.
 *
 * The definition is invalid (`valid: false`) when the initial state is not defined, or when
 * a state that is reachable from the initial state has a transition to an undefined state.
 *
 * States that cannot be reached from the initial state do not invalidate the definition.
 * They are reported as a warning in the `error` property, with `valid: true`.
 *
 * Only states that are defined as own properties of `transitions` are considered. Names
 * that exist on `Object.prototype`, such as `constructor`, are unknown unless explicitly defined.
 */
export function validateTransitionDefinition<T extends string>(
    transitions: Transitions<T>,
    initialState: T,
): { valid: boolean; error?: string } {
    if (!hasOwn(transitions, initialState) || !transitions[initialState]) {
        return {
            valid: false,
            error: `The initial state "${initialState}" is not defined`,
        };
    }
    const states = Object.keys(transitions) as T[];
    const result: { [State in T]: ValidationResult } = states.reduce((res, state) => {
        return {
            ...res,
            [state]: { reachable: false },
        };
    }, {} as any);

    // walk the state graph starting with the initialState and
    // check whether all states are reachable.
    function allStatesReached(): boolean {
        return Object.values(result).every(r => (r as ValidationResult).reachable);
    }
    function walkGraph(state: T) {
        const candidates = transitions[state].to;
        result[state].reachable = true;
        // Do not stop once every state is reached. The outgoing transitions of
        // every reachable state must still be checked for unknown target states.
        for (const candidate of candidates) {
            if (!hasOwn(result, candidate)) {
                throw new Error(`The state "${state}" has a transition to an unknown state "${candidate}"`);
            }
            if (!result[candidate].reachable) {
                walkGraph(candidate);
            }
        }
    }
    try {
        walkGraph(initialState);
    } catch (e: any) {
        return {
            valid: false,
            error: e.message,
        };
    }

    const error = !allStatesReached()
        ? `The following states are unreachable: ${Object.entries(result)
              .filter(([s, v]) => !(v as ValidationResult).reachable)
              .map(([s]) => s)
              .join(', ')}`
        : undefined;

    return {
        valid: true,
        error,
    };
}
