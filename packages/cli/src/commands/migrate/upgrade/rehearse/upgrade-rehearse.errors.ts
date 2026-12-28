import { defineError } from '@vendure/common/lib/command';

/** `--db-url` is the database of the config, so a rehearsal there would upgrade the real database. */
export const rehearseSameDatabase = defineError<{ database: string }>({
    code: 'migrate.upgrade-rehearse-same-database',
    exit: 1,
    message: ({ database }) =>
        `The --db-url is the database of the Vendure config (${database}). A rehearsal upgrades the database it ` +
        'runs on, so it needs a copy: restore a backup of the database into another database or file, and pass ' +
        'its URL. To upgrade this database, run "vendure migrate upgrade run".',
});
