import { Injectable } from '@nestjs/common';
import { ConfigurableOperation, ConfigurableOperationInput } from '@vendure/common/lib/generated-types';
import {
    isForeignSecretPlaceholder,
    REDACTED_SECRET_PLACEHOLDER,
} from '@vendure/common/lib/shared-constants';

import { ConfigurableOperationDef } from '../../../common/configurable-operation';
import { InternalServerError, UserInputError } from '../../../common/error/errors';
import { ConfigService } from '../../../config/config.service';
import {
    ConfigDefType,
    ConfigDefTypeMap,
    getConfigurableOperationDefinitions,
} from '../../../config/configurable-operation-registry';

export type { ConfigDefType, ConfigDefTypeMap };

/**
 * @description
 * Selects the operation definitions that {@link ConfigArgService} parses an input against: either the
 * name of one of the operation types that core knows, such as `'PromotionCondition'`, or a list of
 * definitions that a plugin owns.
 *
 * @docsCategory ConfigurableOperationDef
 */
export type ConfigDefSource = ConfigDefType | ReadonlyArray<ConfigurableOperationDef<any>>;

// A NUL separator that cannot appear in a code or arg name, so the two parts are unambiguous.
function secretArgKey(code: string, argName: string): string {
    return `${code}\0${argName}`;
}

/**
 * This helper class provides methods relating to ConfigurableOperationDef instances.
 */
@Injectable()
export class ConfigArgService {
    private readonly definitionsByType: { [K in ConfigDefType]: Array<ConfigDefTypeMap[K]> };
    /**
     * The `code\0argName` of every registered `secret` config arg, built once so that redaction can
     * look up "is this arg secret" in O(1) per arg rather than scanning the registries per response.
     * Operation codes are expected to be unique across operation types (the framework convention); if
     * two types share a code and one declares a secret arg by the same name, the other is treated as
     * secret too, which fails closed (redacted) rather than open.
     */
    private readonly secretArgKeys = new Set<string>();

    /** The definitions of plugins that were passed to {@link registerDefinitions}. */
    private readonly registeredCustomDefs = new WeakSet<ConfigurableOperationDef<any>>();

    constructor(private configService: ConfigService) {
        this.definitionsByType = getConfigurableOperationDefinitions(this.configService);
        for (const defs of Object.values(this.definitionsByType)) {
            this.addSecretArgKeys(defs);
        }
    }

    /**
     * @description
     * Makes the `secret` args of a plugin's own operation definitions work like those of core's
     * operation types. After this call, {@link hasSecretArg} reports their secret args, so that the
     * `args` of a plugin's own GraphQL type can be redacted with it, and the definitions decrypt
     * their secret args when they run.
     *
     * The `parseInput*` methods call it for the definitions they are given. A plugin that returns the
     * stored arguments of an operation, or runs an operation, before it has parsed an input in the
     * current process, such as after a restart, must call it once at startup, for example in
     * `onApplicationBootstrap`. Calling it again for the same definitions has no effect.
     */
    registerDefinitions(defs: ReadonlyArray<ConfigurableOperationDef<any>>): void {
        const newDefs = defs.filter(def => !this.registeredCustomDefs.has(def));
        for (const def of newDefs) {
            this.registeredCustomDefs.add(def);
            def.setEncryptionStrategy(this.configService.systemOptions.encryptionStrategy);
        }
        this.addSecretArgKeys(newDefs);
    }

    private addSecretArgKeys(defs: ReadonlyArray<ConfigurableOperationDef<any>>) {
        for (const def of defs) {
            for (const [argName, argDef] of Object.entries(def.args)) {
                if ((argDef as { secret?: boolean }).secret === true) {
                    this.secretArgKeys.add(secretArgKey(def.code, argName));
                }
            }
        }
    }

    getDefinitions<T extends ConfigDefType>(defType: T): Array<ConfigDefTypeMap[T]> {
        return this.definitionsByType[defType];
    }

    /**
     * Returns `true` if a registered operation with the given code defines a `secret` arg with the
     * given name. Used to redact secret args on read based on their definition rather than on whether
     * the stored value happens to look encrypted, so that a `secret` arg holding a legacy plaintext
     * value (e.g. written before the field was marked secret) is still redacted rather than leaked.
     */
    hasSecretArg(code: string, argName: string): boolean {
        return this.secretArgKeys.size > 0 && this.secretArgKeys.has(secretArgKey(code, argName));
    }

    getByCode<T extends ConfigDefType>(defType: T, code: string): ConfigDefTypeMap[T] {
        const defsOfType = this.getDefinitions(defType);
        const match = defsOfType.find(def => def.code === code);
        if (!match) {
            throw new UserInputError('error.no-configurable-operation-def-with-code-found', {
                code,
                type: defType,
            });
        }
        return match;
    }

    /**
     * Parses and validates the input to a ConfigurableOperation.
     *
     * When the operation has `secret` args, their values are encrypted at rest. If the incoming
     * value is the redaction placeholder (i.e. the admin did not re-enter the secret), the previously
     * stored value is preserved; on a create there is nothing to preserve, so the placeholder is
     * rejected.
     *
     * `defType` is either the name of a core operation type or a list of definitions owned by a
     * plugin. A list of definitions is checked more strictly than a core type: an unknown argument
     * name is refused, a missing or empty argument takes its `defaultValue` (and is refused when it
     * is required and has none), and a value is checked against the `int`, `float` and `boolean`
     * types and against the `ui.options` of the argument.
     */
    parseInput(
        defType: ConfigDefSource,
        input: ConfigurableOperationInput,
        previous?: ConfigurableOperation,
    ): ConfigurableOperation {
        const { match, args: inputArgs } = this.prepareArgs(defType, input);
        const orderedArgs = this.orderArgsToMatchDef(match, inputArgs);
        const args = this.processSecretArgs(match, orderedArgs, previous);
        return {
            code: input.code,
            args,
        };
    }

    /**
     * Parses input for an operation that is run immediately and never persisted, such as a collection
     * variant preview or a shipping-method test. Unlike {@link parseInput} it does not encrypt `secret`
     * args or resolve the redaction placeholder: the caller-supplied values are validated, ordered and
     * used as-is. This avoids the placeholder-preservation logic (which would otherwise reject a
     * resubmitted placeholder), at the cost that such a transient operation cannot see the stored
     * secret of an existing entity — the caller must supply a real value to exercise it.
     */
    parseInputForExecution(
        defType: ConfigDefSource,
        input: ConfigurableOperationInput,
    ): ConfigurableOperation {
        const { match, args } = this.prepareArgs(defType, input);
        return {
            code: input.code,
            args: this.orderArgsToMatchDef(match, args),
        };
    }

    /**
     * Parses a list of ConfigurableOperation inputs, matching each input to its previously-stored
     * value so that `secret` args submitted as the redaction placeholder are preserved. Matching is
     * by code and by position among entries that share a code, so that duplicate operations (e.g.
     * two promotion conditions with the same code, or two collection filters) each preserve their
     * own stored value rather than all matching the first entry.
     *
     * A plugin can pass its own list of definitions instead of a core operation type. See
     * {@link parseInput} for how the two are checked.
     */
    parseInputList(
        defType: ConfigDefSource,
        inputs: ConfigurableOperationInput[],
        previous: ConfigurableOperation[] = [],
    ): ConfigurableOperation[] {
        const remainingPrevious = [...previous];
        return inputs.map(input => {
            const matchIndex = remainingPrevious.findIndex(p => p.code === input.code);
            const matched = matchIndex === -1 ? undefined : remainingPrevious.splice(matchIndex, 1)[0];
            return this.parseInput(defType, input, matched);
        });
    }

    private isCustomDefs(defType: ConfigDefSource): defType is ReadonlyArray<ConfigurableOperationDef<any>> {
        return Array.isArray(defType);
    }

    /**
     * Finds the definition of the input and checks its args: by the checks of core's own operation
     * types, or, for a list of definitions, by the stricter checks of {@link normalizeCustomArgs}.
     */
    private prepareArgs(
        defType: ConfigDefSource,
        input: ConfigurableOperationInput,
    ): { match: ConfigurableOperationDef; args: ConfigurableOperationInput['arguments'] } {
        if (!this.isCustomDefs(defType)) {
            const coreDef = this.getByCode(defType, input.code);
            return { match: coreDef, args: this.validateCoreArgs(coreDef, input) };
        }
        this.registerDefinitions(defType);
        const match = defType.find(def => def.code === input.code);
        if (!match) {
            throw new UserInputError('error.no-configurable-operation-def-with-code-found', {
                code: input.code,
                type: 'operation',
            });
        }
        return { match, args: this.normalizeCustomArgs(match, input) };
    }

    /**
     * Encrypts the values of any `secret` args, preserving the previously-stored (encrypted) value
     * when the redaction placeholder is submitted.
     */
    private processSecretArgs(
        def: ConfigurableOperationDef,
        args: ConfigurableOperation['args'],
        previous?: ConfigurableOperation,
    ): ConfigurableOperation['args'] {
        return args.map(arg => {
            const argDef = def.args[arg.name];
            if (!argDef?.secret) {
                return arg;
            }
            if (arg.value === REDACTED_SECRET_PLACEHOLDER) {
                const previousArg = previous?.args?.find(a => a.name === arg.name);
                if (!previousArg) {
                    throw new UserInputError('error.secret-value-required', { name: arg.name });
                }
                // Preserve the existing stored (already-encrypted) value.
                return { name: arg.name, value: previousArg.value };
            }
            if (isForeignSecretPlaceholder(arg.value)) {
                // A placeholder from a different version must not be encrypted as a real value.
                throw new UserInputError('error.secret-value-required', { name: arg.name });
            }
            if (arg.value == null || arg.value === '') {
                return arg;
            }
            const encryptionStrategy = this.configService.systemOptions.encryptionStrategy;
            if (!encryptionStrategy) {
                throw new InternalServerError(
                    'A `secret` config arg was used, but no EncryptionStrategy is configured.',
                );
            }
            return { name: arg.name, value: encryptionStrategy.encrypt(arg.value) };
        });
    }

    private orderArgsToMatchDef(def: ConfigurableOperationDef, args: ConfigurableOperation['args']) {
        const output: ConfigurableOperation['args'] = [];
        for (const name of Object.keys(def.args)) {
            const match = args.find(arg => arg.name === name);
            if (match) {
                output.push(match);
            }
        }
        return output;
    }

    private validateCoreArgs(
        def: ConfigurableOperationDef,
        input: ConfigurableOperationInput,
    ): ConfigurableOperationInput['arguments'] {
        this.validateRequiredFields(input, def);
        return input.arguments;
    }

    /**
     * The checks for a plugin's own definitions. Returns the args with the default values filled in
     * and the empty optional args dropped.
     */
    private normalizeCustomArgs(
        def: ConfigurableOperationDef,
        input: ConfigurableOperationInput,
    ): ConfigurableOperationInput['arguments'] {
        const inputArgs = input.arguments ?? [];
        const argNames = Object.keys(def.args);
        const unknownArg = inputArgs.find(arg => !argNames.includes(arg.name));
        if (unknownArg) {
            throw new UserInputError('error.unknown-configurable-argument', {
                code: input.code,
                name: unknownArg.name,
                available: argNames.join(', '),
            });
        }
        const args: ConfigurableOperationInput['arguments'] = [];
        for (const name of argNames) {
            const argDef = def.args[name];
            const value = inputArgs.find(arg => arg.name === name)?.value;
            if (value == null || value === '' || (argDef.list && value === '[]')) {
                if (argDef.defaultValue !== undefined) {
                    args.push({ name, value: serializeDefaultValue(argDef.defaultValue) });
                } else if (argDef.required ?? true) {
                    throw new UserInputError('error.configurable-argument-is-required', { name });
                }
                continue;
            }
            // A secret placeholder is not a value of the arg's type: it is resolved by processSecretArgs.
            if (!argDef.secret || !isSecretPlaceholder(value)) {
                const invalid = findInvalidArgValue(argDef, value);
                if (invalid != null) {
                    throw new UserInputError('error.invalid-configurable-argument-value', {
                        code: input.code,
                        name,
                        value: JSON.stringify(invalid),
                    });
                }
            }
            args.push({ name, value });
        }
        return args;
    }

    private validateRequiredFields(input: ConfigurableOperationInput, def: ConfigurableOperationDef) {
        for (const [name, argDef] of Object.entries(def.args)) {
            if (argDef.required) {
                const inputArg = input.arguments.find(a => a.name === name);

                let valid = false;
                try {
                    if (['string', 'ID', 'datetime'].includes(argDef.type)) {
                        valid = !!inputArg && inputArg.value !== '' && inputArg.value != null;
                    } else {
                        valid = !!inputArg && JSON.parse(inputArg.value) != null;
                    }
                } catch (e: any) {
                    // ignore
                }

                if (!valid) {
                    throw new UserInputError('error.configurable-argument-is-required', {
                        name,
                    });
                }
            }
        }
    }
}

function serializeDefaultValue(value: unknown): string {
    if (typeof value === 'string') {
        return value;
    }
    return value instanceof Date ? value.toISOString() : JSON.stringify(value);
}

function isSecretPlaceholder(value: string): boolean {
    return value === REDACTED_SECRET_PLACEHOLDER || isForeignSecretPlaceholder(value);
}

/**
 * Returns the first item of the value that the arg definition does not allow, or `undefined` when
 * the value is valid. The value of a list arg is a JSON array.
 */
function findInvalidArgValue(
    argDef: ConfigurableOperationDef['args'][string],
    value: string,
): string | undefined {
    let values: unknown[];
    try {
        values = argDef.list ? JSON.parse(value) : [value];
    } catch {
        return value;
    }
    if (!Array.isArray(values)) {
        return value;
    }
    // The `ui` config of a custom component is untyped, so the options are read defensively.
    const uiOptions = (argDef.ui as { options?: unknown } | undefined)?.options;
    const options = Array.isArray(uiOptions) ? (uiOptions as Array<{ value: string }>) : undefined;
    return values
        .map(String)
        .find(
            item =>
                (options != null && !options.some(option => option.value === item)) ||
                (argDef.type === 'int' && !/^-?\d+$/.test(item)) ||
                (argDef.type === 'float' && !Number.isFinite(Number(item))) ||
                (argDef.type === 'boolean' && item !== 'true' && item !== 'false'),
        );
}
