# Vendure v4 Upgrade Plugin

Prepares a Vendure 3.7+ database for the upgrade to v4, so a large shop can do the slow part while v3 keeps running.

`npm install @vendure/v4-upgrade-plugin`

For documentation, see [docs.vendure.io/reference/core-plugins/v4-upgrade-plugin/](https://docs.vendure.io/reference/core-plugins/v4-upgrade-plugin/)

## Previewing the upgrade

The plugin prepares the order prices only. To see everything the upgrade to v4 will do to the database, run the preview of the Vendure 4 CLI in the project folder, on Vendure 3.7 or later:

```bash
npx @vendure/cli@4 migrate upgrade preview
```

The preview only reads the database. It reports what each Channel becomes, the role assignments, the slug conflicts, the date columns on PostgreSQL, the order pricing and the stock settings, and it lists the decisions you must make. Its order pricing section includes the state of this plugin: the layout it found and how many Orders it has converted already. Run only that section with `--only order-pricing`.

Name the version in the command. The `migrate upgrade` commands exist only in the CLI of Vendure 4, and no 3.x version has them, so the `vendure` command of a 3.x project cannot run them. The project keeps its v3 packages: the CLI uses the TypeORM and the database driver of the project.

The preview stops when `synchronize` is on or when a migration of the v3 project has not run. It does not time the order pricing backfill. See [Database Migration](https://docs.vendure.io/guides/developer-guide/migrating-from-v3/database-migration/) for the other commands and for rehearsing the upgrade on a copy of the database.

This plugin works as before: it adds the staging columns and fills them with `preBackfillOrderPricingSnapshot()`.
