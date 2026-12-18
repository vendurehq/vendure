import { Injectable } from '@nestjs/common';
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID, RequestContext, TransactionalConnection, UserInputError } from '@vendure/core';
import { FindOptionsWhere, IsNull } from 'typeorm';

import { EmailContentOverride } from './entities/email-content-override.entity';
import { EmailContentOverrides, validateEmailContent } from './template/email-content';
import { EmailTemplate } from './template/email-template';

/**
 * @description
 * Whether stored text applies to the active Store only, or to all Stores.
 *
 * @docsCategory core plugins/Email
 * @docsPage EmailContent
 * @since 4.0.0
 */
export type EmailContentScope = 'store' | 'all-stores';

/**
 * @description
 * Reads and stores the text that admins set for the content slots of an email. Rendering uses
 * {@link EmailContentService}.`getOverrides()`; the Dashboard uses the rest.
 *
 * @docsCategory core plugins/Email
 * @docsPage EmailContent
 * @since 4.0.0
 */
@Injectable()
export class EmailContentService {
    constructor(private readonly connection: TransactionalConnection) {}

    /**
     * @description
     * The overrides that apply to an email in a language, for the context's Store.
     */
    async getOverrides(
        ctx: RequestContext,
        type: string,
        languageCode: string,
    ): Promise<EmailContentOverrides> {
        const where: Array<FindOptionsWhere<EmailContentOverride>> = [
            { type, languageCode: languageCode as LanguageCode, storeId: IsNull() },
        ];
        // A global context in an installation with several Stores has no Store, so only the text
        // for all Stores applies.
        if (ctx.store) {
            where.push({ type, languageCode: languageCode as LanguageCode, storeId: ctx.store.id });
        }
        const rows = await this.connection.getRepository(ctx, EmailContentOverride).find({ where });
        return {
            store: rows.find(r => r.storeId != null)?.content,
            allStores: rows.find(r => r.storeId == null)?.content,
        };
    }

    async getStored(
        ctx: RequestContext,
        type: string,
        languageCode: LanguageCode,
        scope: EmailContentScope,
    ): Promise<Record<string, string>> {
        const row = await this.findRow(ctx, type, languageCode, this.storeIdFor(ctx, scope));
        return row?.content ?? {};
    }

    /**
     * @description
     * Stores the text of the given slots. An empty string removes a slot's override, so it uses the
     * default (or the all-stores text) again. Slots not in `content` are left as they are.
     */
    async update(
        ctx: RequestContext,
        input: {
            type: string;
            languageCode: LanguageCode;
            scope: EmailContentScope;
            content: Record<string, string>;
            template: EmailTemplate;
        },
    ): Promise<Record<string, string>> {
        const problems = validateEmailContent(input.template, input.content);
        if (problems.length) {
            throw new UserInputError(problems.join('\n'));
        }
        const storeId = this.storeIdFor(ctx, input.scope);
        const existing = await this.lockRow(ctx, input.type, input.languageCode, storeId);
        const merged: Record<string, string> = { ...existing.content };
        for (const [name, text] of Object.entries(input.content)) {
            if (typeof text === 'string' && text.trim() !== '') {
                merged[name] = text;
            } else {
                delete merged[name];
            }
        }
        const repository = this.connection.getRepository(ctx, EmailContentOverride);
        if (!Object.keys(merged).length) {
            await repository.delete(existing.id);
            return {};
        }
        await repository.update(existing.id, { content: merged });
        return merged;
    }

    /**
     * The row of the text, which this creates when there is none, locked until the transaction
     * ends where the database supports row locks. The insert skips a row that exists, so two
     * concurrent saves of new text end up with one row (see `EmailContentOverride.scopeKey`).
     */
    private async lockRow(
        ctx: RequestContext,
        type: string,
        languageCode: LanguageCode,
        storeId: ID | null,
    ): Promise<EmailContentOverride> {
        const scopeKey = scopeKeyFor(storeId);
        const insert = this.connection
            .getRepository(ctx, EmailContentOverride)
            .createQueryBuilder()
            .insert()
            .values({ type, languageCode, storeId, scopeKey, content: {} })
            // The row is read below. Reading back the generated id fails when the row exists.
            .updateEntity(false);
        const upsertTypes = this.connection.rawConnection.driver.supportedUpsertTypes;
        if (upsertTypes.includes('on-conflict-do-update')) {
            await insert.orIgnore().execute();
        } else {
            // MySQL and MariaDB: a no-op update. `orIgnore()` would be INSERT IGNORE, which also
            // turns other errors into warnings.
            await insert.orUpdate(['scopeKey'], ['type', 'languageCode', 'scopeKey']).execute();
        }
        const [row] = await this.connection.lockRows(ctx, EmailContentOverride, {
            type,
            languageCode,
            scopeKey,
        });
        return row;
    }

    private findRow(ctx: RequestContext, type: string, languageCode: LanguageCode, storeId: ID | null) {
        return this.connection.getRepository(ctx, EmailContentOverride).findOne({
            where: { type, languageCode, scopeKey: scopeKeyFor(storeId) },
        });
    }

    private storeIdFor(ctx: RequestContext, scope: EmailContentScope): ID | null {
        if (scope !== 'store') {
            return null;
        }
        if (!ctx.store) {
            throw new UserInputError('Choose a Store to read or save the text of one Store.');
        }
        return ctx.store.id;
    }
}

function scopeKeyFor(storeId: ID | null): string {
    return storeId == null ? 'all-stores' : `store:${String(storeId)}`;
}
