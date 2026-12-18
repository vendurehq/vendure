import { z } from 'zod';

export const input = z.object({
    identifier: z
        .string()
        .min(1)
        .describe(
            'The identifier the administrator logs in with, usually an email address. ' +
                'A new administrator is created when none has it',
        ),
    password: z.string().min(1).optional().describe('The new password. Without it, a password is generated'),
    config: z.string().optional().describe('The path to a custom Vendure config file'),
});

export const output = z.object({
    identifier: z.string().describe('The identifier of the administrator'),
    administratorId: z.string().describe('The id of the administrator'),
    created: z.boolean().describe('True when no user had the identifier, so a new administrator was created'),
    undeleted: z.boolean().describe('True when the administrator had been deleted, and was restored'),
    reenabled: z.boolean().describe('True when the administrator had been disabled, and was enabled'),
    roleAssigned: z
        .boolean()
        .describe('True when the administrator did not hold the SuperAdmin role, and was given it'),
    generatedPassword: z.string().optional().describe('The generated password, when no password was given'),
});

export type RestoreSuperadminInput = z.infer<typeof input>;
export type RestoreSuperadminOutput = z.infer<typeof output>;
