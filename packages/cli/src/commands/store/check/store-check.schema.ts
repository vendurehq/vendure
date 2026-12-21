import { z } from 'zod';

const fix = z.object({
    id: z.string().describe('The id of the change, such as tax-rate.create'),
    path: z
        .array(z.string())
        .optional()
        .describe(
            'The admin tool to call, such as admin_create_tax_rate. Missing when no tool makes the change',
        ),
    input: z.unknown().describe('The arguments of the tool call'),
    description: z.string(),
});

const finding = z.object({
    code: z.string().describe('A namespaced code, such as store.tax.no-rate'),
    severity: z.enum(['ERROR', 'WARNING']),
    message: z.string(),
    storeId: z.union([z.string(), z.number()]).nullable().optional(),
    entityType: z.string().nullable().optional().describe('The type of the entity the finding is about'),
    entityId: z.union([z.string(), z.number()]).nullable().optional(),
    countryCode: z.string().nullable().optional(),
    taxCategoryId: z.union([z.string(), z.number()]).nullable().optional(),
    fixes: z.array(fix),
});

export const input = z.object({});

export const output = z.object({
    ready: z.boolean().describe('False when any finding has the severity ERROR'),
    findings: z.array(finding),
});

export type StoreCheckOutput = z.infer<typeof output>;
export type StoreCheckFinding = z.infer<typeof finding>;
