interface Codemod {
    description: string;
    /** Transforms the project at `targetPath`, the absolute path of the directory to transform. */
    run: (targetPath: string) => Promise<void>;
}

/** The names of the codemods, which the `transform` input takes. To add one, add its name here. */
export const CODEMOD_NAMES = ['channels', 'config-options', 'dashboard-base-ui', 'role-assignments'] as const;

export type CodemodName = (typeof CODEMOD_NAMES)[number];

/** The codemods of `vendure codemod`. The type requires an entry for each of {@link CODEMOD_NAMES}. */
export const CODEMODS: Record<CodemodName, Codemod> = {
    channels: {
        description:
            'Rewrite channel reads, ChannelAware entities and the changed permission APIs for the v4 Store and Market, and flag the rest',
        run: async targetPath => {
            const { channelsMigration } = await import('./channels/channels-migration.js');
            await channelsMigration(targetPath);
        },
    },
    'config-options': {
        description:
            'Update the VendureConfig options whose shape changed in v4, such as a single orderOptions.activeOrderStrategy',
        run: async targetPath => {
            const { configOptionsMigration } = await import('./config-options/config-options-migration.js');
            await configOptionsMigration(targetPath);
        },
    },
    'dashboard-base-ui': {
        description: 'Migrate dashboard extensions from Radix UI to Base UI patterns',
        run: async targetPath => {
            const { dashboardUiMigration } = await import('./dashboard-ui/dashboard-ui-migration.js');
            await dashboardUiMigration(targetPath);
        },
    },
    'role-assignments': {
        description: 'Migrate User.roles and Role.channels to v4 role assignments',
        run: async targetPath => {
            const { roleAssignmentsMigration } =
                await import('./role-assignments/role-assignments-migration.js');
            await roleAssignmentsMigration(targetPath);
        },
    },
};
