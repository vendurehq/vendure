import { Injectable, OnModuleInit } from '@nestjs/common';
import { Permission } from '@vendure/common/lib/generated-types';
import {
    parseSeedSentinel,
    SEED_PARTS,
    SEED_SENTINEL_KEYS,
    SEED_SETTINGS_NAMESPACE,
    SeedPart,
    SeedSentinels,
} from '@vendure/common/lib/seed-sentinel';

import { RequestContext } from '../../../api/common/request-context';
import { SettingsStoreScopes } from '../../../config/settings-store/settings-store-types';
import { SettingsStoreService } from '../settings-store/settings-store.service';

/**
 * @description
 * Reads and writes the seed sentinels. A sentinel records that one {@link SeedPart} was seeded into
 * this database, with the source of the seed code, its version and the answers. It is first written
 * in the same transaction as the seeded data, so the data and the sentinel commit together or not
 * at all.
 *
 * The keys are global, read-only over the GraphQL API, and readable by the SuperAdmin only.
 *
 * @docsCategory import-export
 * @docsPage Seed sentinels
 * @since 4.0.0
 */
@Injectable()
export class SeedSentinelService implements OnModuleInit {
    constructor(private settingsStoreService: SettingsStoreService) {}

    onModuleInit() {
        this.settingsStoreService.register({
            namespace: SEED_SETTINGS_NAMESPACE,
            fields: SEED_PARTS.map(name => ({
                name,
                scope: SettingsStoreScopes.global,
                readonly: true,
                requiresPermission: Permission.SuperAdmin,
            })),
        });
    }

    /**
     * @description
     * The sentinel of a part, or `undefined` when the part has not been seeded.
     */
    async get<P extends SeedPart>(ctx: RequestContext, part: P): Promise<SeedSentinels[P]> {
        return parseSeedSentinel(part, await this.settingsStoreService.get(ctx, SEED_SENTINEL_KEYS[part]));
    }

    /**
     * @description
     * The sentinels of every part.
     */
    async getAll(ctx: RequestContext): Promise<SeedSentinels> {
        return {
            regions: await this.get(ctx, 'regions'),
            structure: await this.get(ctx, 'structure'),
            sampleData: await this.get(ctx, 'sampleData'),
        };
    }

    /**
     * @description
     * Writes the sentinel of a part. The first time, call it inside the transaction that seeds the
     * data.
     */
    async set<P extends SeedPart>(
        ctx: RequestContext,
        part: P,
        value: NonNullable<SeedSentinels[P]>,
    ): Promise<void> {
        const key = SEED_SENTINEL_KEYS[part];
        // `set()` reports a failure in its result instead of throwing. A sentinel that is not
        // written must roll the seed back, so the failure is thrown here.
        const result = await this.settingsStoreService.set(ctx, key, value as any);
        if (!result.result) {
            throw new Error(`Could not write the seed sentinel ${key}: ${result.error ?? ''}`);
        }
    }
}
