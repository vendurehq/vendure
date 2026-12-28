import { COMMAND_ENVELOPE_SCHEMA_VERSION, ERROR_CODE_PATTERN } from '@vendure/common/lib/command';
import { z } from 'zod';

/** The schema of `CommandEnvelope` in `@vendure/common/lib/command`, which no command may stray from. */
const fixSchema = z.strictObject({
    description: z.string(),
    path: z.array(z.string()),
    input: z.record(z.string(), z.unknown()),
});

const needSchema = z.discriminatedUnion('kind', [
    z.strictObject({
        kind: z.literal('input'),
        field: z.string(),
        description: z.string(),
        secret: z.boolean().optional(),
        choices: z.array(z.string()).optional(),
        fix: fixSchema.optional(),
    }),
    z.strictObject({
        kind: z.literal('consent'),
        consent: z.string(),
        description: z.string(),
        digest: z.string(),
        preview: z.unknown().optional(),
        fix: fixSchema.optional(),
    }),
    z.strictObject({
        kind: z.literal('person'),
        action: z.string(),
        summary: z.string(),
        url: z.string(),
        fix: fixSchema.optional(),
        code: z.string().optional(),
    }),
]);

const errorSchema = z.strictObject({
    code: z.string().regex(ERROR_CODE_PATTERN),
    exit: z.number().int().positive(),
    message: z.string().min(1),
    fixes: z.array(fixSchema).optional(),
});

const noticeSchema = z.strictObject({
    level: z.enum(['info', 'warning']),
    message: z.string(),
});

const envelopeBase = {
    schemaVersion: z.literal(COMMAND_ENVELOPE_SCHEMA_VERSION),
    notices: z.array(noticeSchema),
};

/** Each status carries what it promises, and nothing that belongs to another. */
export const commandEnvelopeSchema = z.discriminatedUnion('status', [
    z.strictObject({ ...envelopeBase, status: z.literal('ok'), output: z.unknown() }),
    z.strictObject({ ...envelopeBase, status: z.literal('failed'), output: z.unknown() }),
    z.strictObject({
        ...envelopeBase,
        status: z.literal('incomplete'),
        needs: z.array(needSchema).min(1),
        output: z.unknown().optional(),
    }),
    z.strictObject({ ...envelopeBase, status: z.literal('error'), error: errorSchema }),
]);

export type ParsedEnvelope = z.infer<typeof commandEnvelopeSchema>;
