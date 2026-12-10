import fs from 'fs';
import path from 'path';
import { subset, validRange } from 'semver';
import { describe, expect, it } from 'vitest';

// https://github.com/vendurehq/vendure/issues/4920
//
// The public transport-option types re-exported from `types.ts` extend types from
// nodemailer (e.g. `SMTPTransportOptions extends SMTPTransport.Options`), so nodemailer's
// type declarations are part of the plugin's PUBLISHED `.d.ts` surface. If the package that
// provides them is only a devDependency, consumer projects don't receive it, so
// `SMTPTransportOptions` loses `host`/`port`/... and their config fails to compile (TS2353).
//
// Up to nodemailer@9 the declarations lived in `@types/nodemailer`, which therefore had to
// be a runtime `dependency`. From nodemailer@10 the declarations are bundled with nodemailer
// itself, so `nodemailer` must be a runtime `dependency` and `@types/nodemailer` is no longer
// needed.
//
// Note: this can only be guarded at the packaging level. A type-level test (see
// `transport-options.spec-d.ts`) passes regardless of the dev/prod classification because
// the types are always resolvable inside this repo; the failure only manifests in an
// external consumer's install. This test is the invariant that actually flips between
// the buggy and fixed states.
describe('email-plugin published type dependencies (#4920)', () => {
    const packageRoot = path.join(__dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf-8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
    };
    const typesLeakNodemailer = fs
        .readFileSync(path.join(__dirname, 'types.ts'), 'utf-8')
        .includes("from 'nodemailer/");

    it('re-exports nodemailer types from its public API', () => {
        // Guards the premise below: if a future refactor inlines these types, this fails
        // and the runtime-dependency requirement should be revisited rather than assumed.
        expect(typesLeakNodemailer).toBe(true);
    });

    it('declares nodemailer as a runtime dependency, not a devDependency', () => {
        expect(pkg.dependencies?.nodemailer).toBeTruthy();
        expect(pkg.devDependencies?.nodemailer).toBeUndefined();
    });

    it('only allows nodemailer versions that bundle their types (>=10)', () => {
        // A subset check rejects ranges such as `^10.6.3 || ^9.0.1`, which would still
        // let a consumer install nodemailer@9 without any type declarations.
        const range = pkg.dependencies?.nodemailer ?? '';
        expect(validRange(range)).toBeTruthy();
        expect(subset(range, '>=10.0.0')).toBe(true);
    });
});
