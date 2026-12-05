import { pick } from '@vendure/common/lib/pick';
import { isObject } from '@vendure/common/lib/shared-utils';

/**
 * The value which replaces redacted job data in Admin API responses.
 */
export const REDACTED_JOB_DATA_VALUE = '[redacted]';

/**
 * Keys whose values are redacted at any depth of job data, result and error. Matched exactly
 * and case-insensitively, so keys such as `tokenCount` or `channelToken` are not affected.
 */
const SENSITIVE_KEYS = new Set(
    [
        'passwordResetToken',
        'verificationToken',
        'identifierChangeToken',
        'passwordHash',
        'password',
        'newPassword',
        'currentPassword',
        'accessToken',
        'refreshToken',
        'apiKey',
        'secret',
        'clientSecret',
        'authorization',
        'cookie',
    ].map(key => key.toLowerCase()),
);

/**
 * Matches the depth limit which `Job` applies when it makes job data serializable.
 */
const MAX_DEPTH = 10;

/**
 * @description
 * Returns a JSON-compatible copy of a job's `data`, `result` or `error` for the Admin API
 * `Job` type. The input is never mutated.
 *
 * - The value of every sensitive key is replaced with `'[redacted]'`.
 * - An object with a `templateVars` object, as written by the EmailPlugin and by custom
 *   plugins which follow the same pattern, keeps the `templateVars` keys but every value is
 *   replaced, because the default email handlers put password reset, verification and
 *   identifier change tokens there. Each entry of its `attachments` array keeps only
 *   `filename` and `contentType`, because `content` holds the file body and `path` can be a
 *   presigned URL.
 * - Values with a `toJSON()` method (Date, Buffer, entities) are converted first, as
 *   `JSON.stringify` would do.
 * - Every serialized RequestContext, at any depth, is pruned with
 *   {@link pruneSerializedRequestContext}.
 * - Objects nested deeper than 10 levels, and circular references, are replaced as a whole.
 */
export function redactJobData(value: unknown): any {
    return redact(value, 0, new WeakSet());
}

function redact(input: unknown, depth: number, ancestors: WeakSet<object>): any {
    const source = hasToJSON(input) ? input.toJSON() : input;
    if (source === null || typeof source !== 'object') {
        return source;
    }
    if (MAX_DEPTH < depth || ancestors.has(source)) {
        return REDACTED_JOB_DATA_VALUE;
    }
    // Pruning returns a new object which no other value references, so only the source is
    // tracked: a cycle back to a serialized context closes on it. Only the objects on the
    // current path are tracked, so a value referenced from two places is still output twice,
    // as JSON.stringify would.
    const value = pruneSerializedRequestContext(source) as object;
    ancestors.add(source);
    let output: unknown;
    if (Array.isArray(value)) {
        output = value.map(item => redact(item, depth + 1, ancestors));
    } else {
        const isEmailData = isObject((value as Record<string, unknown>).templateVars);
        const result: Record<string, unknown> = {};
        for (const [key, child] of Object.entries(value)) {
            if (SENSITIVE_KEYS.has(key.toLowerCase())) {
                result[key] = REDACTED_JOB_DATA_VALUE;
            } else if (isEmailData && key === 'templateVars') {
                result[key] = Object.fromEntries(
                    Object.keys(child as object).map(k => [k, REDACTED_JOB_DATA_VALUE]),
                );
            } else if (isEmailData && key === 'attachments' && Array.isArray(child)) {
                result[key] = child.map((attachment: Record<string, unknown>) =>
                    isObject(attachment)
                        ? redact(pick(attachment, ['filename', 'contentType']), depth + 2, ancestors)
                        : REDACTED_JOB_DATA_VALUE,
                );
            } else {
                result[key] = redact(child, depth + 1, ancestors);
            }
        }
        output = result;
    }
    ancestors.delete(source);
    return output;
}

function hasToJSON(value: unknown): value is { toJSON: () => unknown } {
    return value !== null && typeof value === 'object' && typeof (value as any).toJSON === 'function';
}

/**
 * @description
 * Returns the Admin API shape of a serialized RequestContext, and any other value unchanged. A
 * value is a serialized context when it has `_apiType`, `_channel` and `_languageCode`, so other
 * data with a `_channel` key is left as it is. The input is never mutated.
 *
 * The context keeps `_apiType`, `_languageCode`, `_isAuthorized` and `_authorizedAsOwnerOnly`.
 * `_channel` keeps `id`, `code` and `token`, because the full Channel can carry custom fields
 * which are restricted by permission or internal. `_session` is copied without any `token` or
 * `channelPermissions` key at any depth, so neither the session token nor the user's
 * permissions come back through a reference inside the session. Everything else, including the
 * raw request which contexts serialized by older versions still hold, is dropped.
 *
 * The session copy holds no object of the input: a cycle back into the context is replaced
 * with `'[redacted]'` where it closes, and so is anything nested deeper than 10 levels.
 */
export function pruneSerializedRequestContext(value: unknown): unknown {
    if (!isSerializedRequestContext(value)) {
        return value;
    }
    const channel = value._channel;
    const session = isObject(value._session)
        ? (withoutSessionCredentials(value._session, 0, new WeakSet([value])) as Record<string, unknown>)
        : undefined;
    return {
        ...pick(value, ['_apiType', '_languageCode', '_authorizedAsOwnerOnly', '_isAuthorized']),
        _channel: isObject(channel) ? pick(channel as Record<string, unknown>, ['id', 'code', 'token']) : {},
        _session: session ? { ...session, user: session.user ?? {} } : {},
    };
}

const SESSION_CREDENTIAL_KEYS = new Set(['token', 'channelPermissions']);

/**
 * A copy of a serialized session without any `token` or `channelPermissions` key at any depth.
 * `ancestors` holds the objects on the current path, starting with the context itself.
 */
function withoutSessionCredentials(input: unknown, depth: number, ancestors: WeakSet<object>): unknown {
    const source = hasToJSON(input) ? input.toJSON() : input;
    if (source === null || typeof source !== 'object') {
        return source;
    }
    if (MAX_DEPTH < depth || ancestors.has(source)) {
        return REDACTED_JOB_DATA_VALUE;
    }
    ancestors.add(source);
    const output = Array.isArray(source)
        ? source.map(item => withoutSessionCredentials(item, depth + 1, ancestors))
        : Object.fromEntries(
              Object.entries(source)
                  .filter(([key]) => !SESSION_CREDENTIAL_KEYS.has(key))
                  .map(([key, child]) => [key, withoutSessionCredentials(child, depth + 1, ancestors)]),
          );
    ancestors.delete(source);
    return output;
}

function isSerializedRequestContext(value: unknown): value is Record<string, unknown> {
    return isObject(value) && '_apiType' in value && '_channel' in value && '_languageCode' in value;
}
