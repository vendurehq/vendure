import { UPGRADE_ENTITY_MAPPING_FILE } from '@vendure/common/lib/upgrade-steps';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { ModuleResolutionKind, Project, QuoteKind, ScriptTarget } from 'ts-morph';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { report } from '../shared/report.js';

import { ApiMessages } from './api-breaks.js';
import { channelsMigration, FLAG_PREFIX, transformSourceFile } from './channels-migration.js';
import { findCurrentUserChannels, flagCurrentUserChannelsInFile } from './current-user-documents.js';
import { EntityMessages, updateCoreImports } from './entity-shapes.js';
import { EntityShape, readMappingFile, writeStarterMapping } from './mapping-file.js';
import { UNINFERRED_SCOPE } from './rules.js';

vi.mock('../shared/report.js', () => ({
    report: { info: vi.fn(), warn: vi.fn(), progress: vi.fn() },
}));

/** The parts of `@vendure/core` the entity and API rules look at. */
const VENDURE_CORE = `
export type ID = string | number;
export declare class VendureEntity { id: ID }
export declare class Channel extends VendureEntity { code: string }
export declare class Store extends VendureEntity {}
export declare class Seller extends VendureEntity {}
export declare class CustomerPool extends VendureEntity {}
export interface ChannelAware { channels: Channel[] }
export interface StoreAware { stores: Store[] }
export type EntityOwner = { kind: 'global' } | { kind: 'store'; storeId: ID } | { kind: 'seller'; sellerId: ID };
export interface StoreRecord { storeId: ID }
export interface Owned { ownerStoreId: ID | null }
export interface PoolScoped { poolId: ID }
export declare function StoreRecordColumns(): ClassDecorator;
export declare function OwnedColumns(): ClassDecorator;
export declare function PoolScopedColumns(): ClassDecorator;
export declare class RequestContext {
    get channelId(): ID; get storeId(): ID;
    userHasPermissions(p: string[], target?: EntityOwner | ID): boolean;
    userHasAllPermissions(p: string[], target?: EntityOwner | ID): boolean;
}
export declare class TransactionalConnection {
    findOneInChannel<T>(ctx: RequestContext, entity: new () => T, id: ID, channelId: ID, options?: any): Promise<T | undefined>;
    findByIdsInChannel<T>(ctx: RequestContext, entity: new () => T, ids: ID[], channelId: ID, options?: any): Promise<T[]>;
    findInChannel<T>(ctx: RequestContext, entity: new () => T, channelId: ID, options?: any): Promise<T[]>;
    getRepository<T>(ctx: RequestContext, entity: new () => T): { find(options?: any): Promise<T[]> };
}
export declare class ChannelService {
    assignToCurrentChannel<T>(entity: T, ctx: RequestContext): Promise<T>;
    assignToChannels<T>(ctx: RequestContext, entity: new () => T, id: ID, channelIds: ID[]): Promise<T>;
}
export declare class RoleService {
    userHasPermissionOnChannel(ctx: RequestContext, channelId: ID, p: string): Promise<boolean>;
    userHasAnyPermissionsOnChannel(ctx: RequestContext, channelId: ID, p: string[]): Promise<boolean>;
}
export declare class ExternalAuthenticationService {
    createAdministratorAndUser(ctx: RequestContext, config: { identifier: string; roles?: any[]; roleAssignments?: any[] }): Promise<any>;
}
export interface SessionCacheStrategy { get(token: string): any }
export interface SplitOrderContents { sellerId: ID; channelId?: ID; lines: any[] }
export interface OrderSellerStrategy { splitOrder?(ctx: RequestContext): SplitOrderContents[] }
`;
const VENDURE_COMMON = `
export type CurrentUser = { id: string; channels: Array<{ id: string }>; scopes: any };
`;
const TYPEORM = `
export declare function Entity(): ClassDecorator;
export declare function Column(): PropertyDecorator;
export declare function ManyToMany(target: () => any, options?: any): PropertyDecorator;
export declare function JoinTable(options?: any): PropertyDecorator;
`;

const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
        strict: true,
        target: ScriptTarget.ES2020,
        moduleResolution: ModuleResolutionKind.Node10,
        experimentalDecorators: true,
    },
    manipulationSettings: { quoteKind: QuoteKind.Single, useTrailingCommas: true },
});
project.createSourceFile('/node_modules/@vendure/core/index.d.ts', VENDURE_CORE);
project.createSourceFile('/node_modules/@vendure/common/lib/generated-types.d.ts', VENDURE_COMMON);
project.createSourceFile('/node_modules/typeorm/index.d.ts', TYPEORM);

let fileCounter = 0;
function transform(code: string, shapes: Record<string, EntityShape> = {}) {
    fileCounter++;
    const sourceFile = project.createSourceFile(`/src/entities-${fileCounter}.ts`, code);
    const entityShapes = new Map(Object.entries(shapes));
    const result = transformSourceFile(sourceFile, { entityShapes });
    const again = () => transformSourceFile(sourceFile, { entityShapes });
    return { ...result, sourceFile, text: sourceFile.getFullText(), again };
}

function todo(message: string) {
    return `${FLAG_PREFIX} ${message}`;
}

const brandEntity = (extra = '') => `import { Channel, ChannelAware, VendureEntity } from '@vendure/core';
import { Column, Entity, JoinTable, ManyToMany } from 'typeorm';

@Entity()
export class Brand extends VendureEntity implements ChannelAware${extra} {
    @Column() name: string;

    @ManyToMany(type => Channel)
    @JoinTable()
    channels: Channel[];
}
`;

beforeEach(() => {
    vi.mocked(report.warn).mockClear();
});

describe('ChannelAware entities', () => {
    it('flags an entity with no shape and reports it as unmapped', () => {
        const { text, unmapped, flagged, again } = transform(brandEntity());
        expect(unmapped).toEqual(['Brand']);
        expect(flagged).toBe(1);
        expect(text).toContain(todo(EntityMessages.unmapped('Brand')) + '\n@Entity()');
        expect(text).toContain('implements ChannelAware');
        expect(again().comments).toBe(0);
    });

    it('rewrites a StoreAware entity to a stores relation', () => {
        const { text, rewritten, flagged, unmapped, again } = transform(brandEntity(), {
            Brand: 'StoreAware',
        });
        expect(rewritten).toBe(1);
        expect(flagged).toBe(1);
        expect(unmapped).toEqual([]);
        expect(text).toContain(todo(EntityMessages.dataMigration('Brand', 'StoreAware')) + '\n@Entity()');
        expect(text).toContain('migrateStoreAwareEntity()');
        expect(text).toContain('export class Brand extends VendureEntity implements StoreAware {');
        expect(text).toContain('    @ManyToMany(type => Store)\n    @JoinTable()\n    stores: Store[];');
        expect(text).toContain("import { VendureEntity, Store, StoreAware } from '@vendure/core';");
        const second = again();
        expect(second.rewritten).toBe(0);
        expect(second.comments).toBe(0);
    });

    it('rewrites a StoreRecord entity to the Store record columns', () => {
        const { text } = transform(brandEntity(), { Brand: 'StoreRecord' });
        expect(text).toContain(
            '@StoreRecordColumns()\n@Entity()\nexport class Brand extends VendureEntity implements StoreRecord {',
        );
        expect(text).toContain('    @Column() name: string;\n\n    storeId: ID;\n\n    store?: Store;\n}');
        expect(text).not.toContain('ManyToMany(type => Channel)');
        expect(text).toContain(
            "import { VendureEntity, ID, Store, StoreRecord, StoreRecordColumns } from '@vendure/core';",
        );
        // The typeorm imports are the project's to tidy: a linter reports the unused ones
        expect(text).toContain("import { Column, Entity, JoinTable, ManyToMany } from 'typeorm';");
    });

    it('rewrites an Owned entity to the owner columns', () => {
        const { text } = transform(brandEntity(), { Brand: 'Owned' });
        expect(text).toContain('@OwnedColumns()\n@Entity()');
        expect(text).toContain('implements Owned {');
        expect(text).toContain(
            '    ownerStoreId: ID | null;\n\n    ownerStore?: Store | null;\n\n' +
                '    ownerSellerId: ID | null;\n\n    ownerSeller?: Seller | null;',
        );
        expect(text).toContain(
            "import { VendureEntity, ID, Owned, OwnedColumns, Seller, Store } from '@vendure/core';",
        );
    });

    it('rewrites a PoolScoped entity to the pool column', () => {
        const { text } = transform(brandEntity(), { Brand: 'PoolScoped' });
        expect(text).toContain('@PoolScopedColumns()\n@Entity()');
        expect(text).toContain('implements PoolScoped {');
        expect(text).toContain('    poolId: ID;\n\n    pool?: CustomerPool;');
    });

    it('removes the relation of a Child and flags it', () => {
        const { text, flagged } = transform(brandEntity(', Disposable'), { Brand: 'Child' });
        expect(flagged).toBe(1);
        expect(text).toContain(todo(EntityMessages.child('Brand')));
        expect(text).toContain('export class Brand extends VendureEntity implements Disposable {');
        expect(text).toContain('    @Column() name: string;\n}');
        expect(text).toContain("import { VendureEntity } from '@vendure/core';");
    });

    it('removes the implements clause of a Child that implements nothing else', () => {
        const { text } = transform(brandEntity(), { Brand: 'Child' });
        expect(text).toContain('export class Brand extends VendureEntity {');
    });

    it('flags a relation with options instead of rewriting it', () => {
        const code = brandEntity().replace('@JoinTable()', "@JoinTable({ name: 'brand_channels' })");
        const { text, rewritten, flagged } = transform(code, { Brand: 'StoreAware' });
        expect(rewritten).toBe(0);
        expect(flagged).toBe(1);
        expect(text).toContain(todo(EntityMessages.customRelation('Brand', 'StoreAware')));
        expect(text).toContain('channels: Channel[];');
        expect(text).toContain('implements ChannelAware');
    });

    it('leaves a project interface called ChannelAware alone', () => {
        const { text, flagged } = transform(`
interface ChannelAware { channels: string[] }
export class Brand implements ChannelAware { channels: string[] = [] }
`);
        expect(flagged).toBe(0);
        expect(text).not.toContain(FLAG_PREFIX);
    });
});

describe('queries and assignments of mapped entities', () => {
    const preamble = `import { ChannelService, RequestContext, TransactionalConnection } from '@vendure/core';
declare const ctx: RequestContext;
declare const connection: TransactionalConnection;
declare const channelService: ChannelService;
declare class Brand { id: string }
declare const brand: Brand;
`;

    it('rewrites the channel reads of StoreAware and StoreRecord entities to the Store reads', () => {
        const { text, rewritten, flagged } = transform(
            preamble +
                `connection.findOneInChannel(ctx, Brand, 1, ctx.channelId);
connection.findInChannel(ctx, Brand, channelId, { take: 1 });
connection.findByIdsInChannel(ctx, Brand, [1], ctx.channelId, {});
declare const channelId: string;
`,
            { Brand: 'StoreRecord' },
        );
        expect(rewritten).toBe(3);
        expect(flagged).toBe(0);
        expect(text).toContain('connection.findByIdsInStore(ctx, Brand, [1], ctx.storeId, {});');
        expect(text).toContain('connection.findOneInStore(ctx, Brand, 1, ctx.storeId);');
        expect(text).toContain('connection.findInStore(ctx, Brand, channelId, { take: 1 });');
    });

    it('flags the channel reads of Owned and PoolScoped entities once', () => {
        const { text, flagged } = transform(
            preamble + 'connection.findOneInChannel(ctx, Brand, 1, ctx.channelId);\n',
            { Brand: 'Owned' },
        );
        expect(flagged).toBe(1);
        expect(text).toContain(todo(EntityMessages.query.Owned('Brand')));
        expect(text).toContain('ctx.channelId');
    });

    it('flags assignments to the current channel and to channels', () => {
        const { text } = transform(
            preamble +
                `channelService.assignToCurrentChannel(brand, ctx);
channelService.assignToChannels(ctx, Brand, 1, [2]);
`,
            { Brand: 'StoreAware' },
        );
        expect(text).toContain(todo(EntityMessages.assign.StoreAware('Brand')));
        expect(text).toContain(todo(EntityMessages.assignToChannels('Brand', 'StoreAware')));
    });

    // OSS-2095: single table inheritance, where the mapped entity is the parent
    it('finds the mapped entity of a child entity class', () => {
        const { text, rewritten, flagged, again } = transform(
            `${preamble}class Premium extends Brand {}
class Gold extends Premium {}
class Silver extends Brand {}
class Unrelated {}
declare const gold: Gold;
declare const either: Gold | Silver;
declare const unrelated: Unrelated;
function assign<T extends Premium>(value: T) {
    channelService.assignToCurrentChannel(value, ctx);
}
channelService.assignToCurrentChannel(gold, ctx);
channelService.assignToCurrentChannel(either, ctx);
channelService.assignToCurrentChannel(unrelated, ctx);
channelService.assignToChannels(ctx, Gold, 1, [2]);
connection.findOneInChannel(ctx, Gold, 1, ctx.channelId);
connection.getRepository(ctx, Gold).find({ relations: ['channels'] });
connection.getRepository(ctx, Gold).find({ where: { channels: { id: ctx.channelId } } });
`,
            { Brand: 'StoreRecord' },
        );
        expect(text.split(todo(EntityMessages.assign.StoreRecord('Brand'))).length).toBe(4);
        expect(text).toContain(todo(EntityMessages.assignToChannels('Brand', 'StoreRecord')));
        expect(text).toContain(todo(EntityMessages.relationPath('Brand', 'StoreRecord')));
        expect(text).toContain('connection.findOneInStore(ctx, Gold, 1, ctx.storeId);');
        expect(rewritten).toBe(1);
        expect(text).toContain(todo(EntityMessages.query.StoreRecord('Brand')));
        expect(flagged).toBe(6);
        expect(again().comments).toBe(0);
    });

    it('uses the shape of a child entity class which has its own', () => {
        const { text } = transform(
            `${preamble}class Premium extends Brand {}
declare const premium: Premium;
channelService.assignToCurrentChannel(premium, ctx);
`,
            { Brand: 'StoreRecord', Premium: 'Owned' },
        );
        expect(text).toContain(todo(EntityMessages.assign.Owned('Premium')));
    });

    it('removes the flags of an earlier run once the entity is mapped', () => {
        const code =
            brandEntity() +
            `
import { RequestContext, TransactionalConnection } from '@vendure/core';
declare const ctx: RequestContext;
declare const connection: TransactionalConnection;
export const load = () => connection.findOneInChannel(ctx, Brand, 1, ctx.channelId);
`;
        const first = transform(code);
        expect(first.text.split(FLAG_PREFIX).length).toBe(3);
        fileCounter++;
        const sourceFile = project.createSourceFile(`/src/entities-${fileCounter}.ts`, first.text);
        transformSourceFile(sourceFile, { entityShapes: new Map([['Brand', 'StoreAware']]) });
        const text = sourceFile.getFullText();
        expect(text.split(FLAG_PREFIX).length).toBe(2);
        expect(text).toContain(todo(EntityMessages.dataMigration('Brand', 'StoreAware')));
        expect(text).not.toContain(EntityMessages.unmapped('Brand'));
        expect(text).not.toContain(UNINFERRED_SCOPE);
        expect(text).toContain('connection.findOneInStore(ctx, Brand, 1, ctx.storeId)');
        expect(text).toContain('implements StoreAware');
    });

    it('removes the flags of an earlier run inside a call over several lines, once', () => {
        const stale = `// TODO(vendure-v4): Brand: ${UNINFERRED_SCOPE}. Likely ctx.storeId if it becomes StoreAware.`;
        const { text } = transform(
            preamble +
                `${stale}
connection.findOneInChannel(
    ctx,
    Brand,
    1,
    ${stale}
    ctx.channelId,
);
${stale}
connection.findInChannel(ctx, Brand, ctx.channelId);
`,
            { Brand: 'StoreAware' },
        );
        expect(text).not.toContain(UNINFERRED_SCOPE);
        expect(text).toContain(
            'connection.findOneInStore(\n    ctx,\n    Brand,\n    1,\n    ctx.storeId,\n);',
        );
        expect(text).toContain(');\nconnection.findInStore(ctx, Brand, ctx.storeId);');
    });

    it('replaces the generic flag of a repository read with the flag of the shape', () => {
        const stale = `// TODO(vendure-v4): Brand: ${UNINFERRED_SCOPE}. Likely ctx.storeId if it becomes StoreAware.`;
        const code =
            preamble +
            `${stale}\nconnection.getRepository(ctx, Brand).find({ where: { channelId: ctx.channelId } });\n`;
        const first = transform(code, { Brand: 'StoreAware' });
        expect(first.text).not.toContain(UNINFERRED_SCOPE);
        expect(first.text).toContain(todo(EntityMessages.query.StoreAware('Brand')));
        expect(first.text.split(FLAG_PREFIX).length).toBe(2);
        const second = transform(first.text, { Brand: 'StoreAware' });
        expect(second.text.split(EntityMessages.query.StoreAware('Brand')).length).toBe(2);
    });

    it('removes the generic flag once for two reads on a line, and above a multi-line statement', () => {
        const stale = `// TODO(vendure-v4): Brand: ${UNINFERRED_SCOPE}. Likely ctx.storeId if it becomes StoreAware.`;
        const { text } = transform(
            preamble +
                `${stale}
connection.getRepository(ctx, Brand).find({ where: { channelId: ctx.channelId, other: ctx.channelId } });
${stale}
connection.getRepository(ctx, Brand).find({
    where: {
        channelId: ctx.channelId,
    },
});
`,
            { Brand: 'StoreAware' },
        );
        expect(text).not.toContain(UNINFERRED_SCOPE);
        expect(text).toContain(
            'connection.getRepository(ctx, Brand).find({ where: { channelId: ctx.channelId, other: ctx.channelId } });',
        );
        expect(text).toContain('connection.getRepository(ctx, Brand).find({\n    where: {');
    });

    it('detects an entity implementing a ChannelAware that the upgraded core no longer declares', () => {
        const upgraded = new Project({
            useInMemoryFileSystem: true,
            compilerOptions: {
                target: ScriptTarget.ES2020,
                moduleResolution: ModuleResolutionKind.Node10,
                experimentalDecorators: true,
            },
        });
        upgraded.createSourceFile(
            '/node_modules/@vendure/core/index.d.ts',
            'export declare class VendureEntity { id: string }',
        );
        upgraded.createSourceFile('/node_modules/typeorm/index.d.ts', TYPEORM);
        const sourceFile = upgraded.createSourceFile(
            '/src/brand.ts',
            brandEntity()
                .replace(
                    'import { Channel, ChannelAware, VendureEntity }',
                    'import { ChannelAware, VendureEntity }',
                )
                .replace('ManyToMany(type => Channel)', 'ManyToMany(type => Object)')
                .replace('Channel[]', 'any[]'),
        );
        const result = transformSourceFile(sourceFile, { entityShapes: new Map() });
        expect(result.unmapped).toEqual(['Brand']);
    });

    it('replaces the flags of an earlier run on a flag-only read and a custom relation', () => {
        const stale = `// TODO(vendure-v4): Brand: ${UNINFERRED_SCOPE}.`;
        const read = transform(
            preamble + `${stale}\nconnection.findOneInChannel(ctx, Brand, 1, ctx.channelId);\n`,
            { Brand: 'PoolScoped' },
        );
        expect(read.text).not.toContain(UNINFERRED_SCOPE);
        expect(read.text).toContain(todo(EntityMessages.query.PoolScoped('Brand')));

        const code = brandEntity()
            .replace('@JoinTable()', "@JoinTable({ name: 'brand_channels' })")
            .replace('@Entity()\nexport', `${todo(EntityMessages.unmapped('Brand'))}\n@Entity()\nexport`);
        const entity = transform(code, { Brand: 'Owned' });
        expect(entity.text).not.toContain(EntityMessages.unmapped('Brand'));
        expect(entity.text).toContain(todo(EntityMessages.customRelation('Brand', 'Owned')));
    });

    it('flags relation paths and joins that name the channels relation of a mapped entity', () => {
        const { text } = transform(
            `import { RequestContext } from '@vendure/core';
declare class Brand { id: string }
declare const ctx: RequestContext;
declare function repo(ctx: RequestContext, entity: unknown): any;
repo(ctx, Brand).find({ relations: ['channels'] });
repo(ctx, Brand).find({ relations: { channels: true } });
repo(ctx, Brand).createQueryBuilder('brand').leftJoin('brand.channels', 'channel');
const other = { relations: ['channels'] };
`,
            { Brand: 'StoreRecord' },
        );
        const message = todo(EntityMessages.relationPath('Brand', 'StoreRecord'));
        expect(text.split(message).length).toBe(4);
        expect(text).not.toContain(message + '\nconst other');
    });

    it('does not touch the reads of unmapped entities', () => {
        const { text } = transform(preamble + 'connection.findInChannel(ctx, Brand, 1);\n');
        expect(text).toContain('connection.findInChannel(ctx, Brand, 1);');
    });
});

describe('core imports', () => {
    it('adds value imports to a value import, never to an import type', () => {
        fileCounter++;
        const sourceFile = project.createSourceFile(
            `/src/imports-${fileCounter}.ts`,
            "import type { ChannelAware } from '@vendure/core';\nexport const x = 1;\n",
        );
        updateCoreImports(sourceFile, new Set(['OwnedColumns']), new Set(['ChannelAware']));
        const text = sourceFile.getFullText();
        expect(text).not.toContain('import type');
        expect(text).toContain("import { OwnedColumns } from '@vendure/core';");
    });
});

describe('changed role and permission APIs', () => {
    const preamble = `import { ExternalAuthenticationService, RequestContext, RoleService } from '@vendure/core';
declare const ctx: RequestContext;
declare const roleService: RoleService;
declare const external: ExternalAuthenticationService;
declare const channelId: string;
declare const storeId: string;
`;

    it('rewrites a plain id permission target to a Store target', () => {
        const { text, rewritten, flagged, again } = transform(
            preamble +
                `ctx.userHasPermissions(['ReadCatalog'], channelId);
ctx.userHasAllPermissions(['ReadCatalog'], storeId);
ctx.userHasPermissions(['ReadCatalog'], ctx.channelId);
roleService.userHasPermissionOnChannel(ctx, channelId, 'ReadCatalog');
`,
        );
        expect(rewritten).toBe(4);
        expect(flagged).toBe(2);
        expect(text).toContain(
            todo(ApiMessages.permissionTarget('channelId')) +
                "\nctx.userHasPermissions(['ReadCatalog'], { kind: 'store', storeId: channelId });",
        );
        expect(text).toContain(
            "ctx.userHasAllPermissions(['ReadCatalog'], { kind: 'store', storeId: storeId });",
        );
        expect(text).toContain(
            "ctx.userHasPermissions(['ReadCatalog'], { kind: 'store', storeId: ctx.storeId });",
        );
        expect(text).toContain(
            "roleService.userHasPermissionsFresh(ctx, ['ReadCatalog'], { kind: 'store', storeId: channelId });",
        );
        const second = again();
        expect(second.rewritten).toBe(0);
        expect(second.comments).toBe(0);
    });

    it('leaves scope and global targets alone', () => {
        const { text, rewritten, flagged } = transform(
            preamble +
                `ctx.userHasPermissions(['ReadCatalog'], { kind: 'global' });
ctx.userHasPermissions(['ReadCatalog'], { kind: 'seller', sellerId: 1 });
ctx.userHasPermissions(['ReadCatalog']);
`,
        );
        expect(rewritten + flagged).toBe(0);
        expect(text).not.toContain(FLAG_PREFIX);
    });

    it('flags a target whose type is unknown', () => {
        const { text } = transform(
            preamble + "declare const x: any;\nctx.userHasPermissions(['ReadCatalog'], x);\n",
        );
        expect(text).toContain(todo(ApiMessages.unknownPermissionTarget));
    });

    it('flags the roles of createAdministratorAndUser', () => {
        const { text } = transform(
            preamble + "external.createAdministratorAndUser(ctx, { identifier: 'a', roles: [] });\n",
        );
        expect(text).toContain(todo(ApiMessages.externalAuthRoles));
    });

    it('flags CurrentUser.channels, SplitOrderContents.channelId, setOrderLineSellerChannel and SessionCacheStrategy', () => {
        const { text } =
            transform(`import { OrderSellerStrategy, SessionCacheStrategy, SplitOrderContents } from '@vendure/core';
import { CurrentUser } from '@vendure/common/lib/generated-types';
declare const user: CurrentUser;
declare const split: SplitOrderContents;
const ids = user.channels.map(c => c.id);
const sellerChannel = split.channelId;
const contents: SplitOrderContents = { sellerId: 1, channelId: 2, lines: [] };
export class MyStrategy implements OrderSellerStrategy {
    setOrderLineSellerChannel() {}
}
export class MyCache implements SessionCacheStrategy {
    get(token: string) {}
}
`);
        expect(text).toContain(todo(ApiMessages.currentUserChannels) + '\nconst ids');
        expect(text).toContain(todo(ApiMessages.splitOrderChannelId) + '\nconst sellerChannel');
        expect(text).toContain(todo(ApiMessages.splitOrderChannelId) + '\nconst contents');
        expect(text).toContain(
            todo(ApiMessages.setOrderLineSellerChannel) + '\n    setOrderLineSellerChannel',
        );
        expect(text).toContain(todo(ApiMessages.sessionCacheStrategy) + '\nexport class MyCache');
    });

    it('flags CurrentUser.channels in gql templates', () => {
        const { text } = transform(`declare function gql(s: TemplateStringsArray): any;
const ME = gql\`
    query Me {
        me { id channels { id } }
    }
\`;
`);
        expect(text).toContain(todo(ApiMessages.currentUserChannels) + '\nconst ME = gql');
    });
});

describe('the comment prefix', () => {
    it('counts a comment of an earlier run with the old prefix as present', () => {
        const message = EntityMessages.unmapped('Brand');
        const code = brandEntity().replace('@Entity()\nexport', `// TODO(v4-channels): ${message}\nexport`);
        expect(code).toContain('// TODO(v4-channels)');
        const { comments } = transform(code);
        expect(comments).toBe(0);
    });
});

describe('CurrentUser documents', () => {
    it('finds channels on me and on CurrentUser fragments only', () => {
        const document = `
query { me { channels { id } } }
mutation { login(username: "a", password: "b") { ... on CurrentUser { id channels { code } } } }
fragment U on CurrentUser { channels { id } }
query { administrator(id: 1) { channels { id } } }
`;
        expect(findCurrentUserChannels(document)).toHaveLength(3);
    });

    it('flags a .graphql file once', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemod-graphql-'));
        try {
            const file = path.join(dir, 'me.graphql');
            await fs.writeFile(file, 'query Me {\n    me {\n        channels { id }\n    }\n}\n');
            expect(await flagCurrentUserChannelsInFile(file)).toBe(1);
            expect(await fs.readFile(file, 'utf-8')).toContain(
                `        # TODO(vendure-v4): ${ApiMessages.currentUserChannels}\n        channels { id }`,
            );
            expect(await flagCurrentUserChannelsInFile(file)).toBe(0);
        } finally {
            await fs.remove(dir);
        }
    });
});

describe('the mapping file', () => {
    let dir: string;
    beforeEach(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemod-mapping-'));
    });
    afterEach(async () => {
        await fs.remove(dir);
    });

    it('writes a starter file with the unmapped entities, then adds only new ones', () => {
        const first = readMappingFile(dir);
        expect(first.exists).toBe(false);
        expect(writeStarterMapping(dir, first, ['Review', 'Brand', 'Brand'])).toEqual(['Brand', 'Review']);
        expect(fs.readJsonSync(path.join(dir, UPGRADE_ENTITY_MAPPING_FILE))).toEqual({
            Review: null,
            Brand: null,
        });

        fs.writeJsonSync(path.join(dir, UPGRADE_ENTITY_MAPPING_FILE), { Brand: 'StoreAware', Review: null });
        const second = readMappingFile(dir);
        expect(second.shapes).toEqual(new Map([['Brand', 'StoreAware']]));
        expect(writeStarterMapping(dir, second, ['Review', 'Ticket'])).toEqual(['Ticket']);
        expect(fs.readJsonSync(path.join(dir, UPGRADE_ENTITY_MAPPING_FILE))).toEqual({
            Brand: 'StoreAware',
            Review: null,
            Ticket: null,
        });
    });

    it('reads an entry with the name of the v3 join table', () => {
        fs.writeJsonSync(path.join(dir, UPGRADE_ENTITY_MAPPING_FILE), {
            Brand: { shape: 'StoreAware', channelJoinTable: 'brand_channels' },
            Ticket: { shape: 'Store' },
        });
        const loaded = readMappingFile(dir);
        expect(loaded.shapes).toEqual(new Map([['Brand', 'StoreAware']]));
        expect(loaded.invalid).toEqual(['Ticket']);
    });

    it('leaves an entity that the upgrade skips unmapped, without a warning', () => {
        fs.writeJsonSync(path.join(dir, UPGRADE_ENTITY_MAPPING_FILE), {
            Quote: 'Skip',
            Offer: { shape: 'Skip', channelJoinTable: 'offers' },
        });
        const loaded = readMappingFile(dir);
        expect(loaded.shapes).toEqual(new Map());
        expect(loaded.invalid).toEqual([]);
    });

    it('reports invalid shapes and refuses a file that is not an object', () => {
        fs.writeJsonSync(path.join(dir, UPGRADE_ENTITY_MAPPING_FILE), { Brand: 'Store' });
        expect(readMappingFile(dir).invalid).toEqual(['Brand']);
        fs.writeFileSync(path.join(dir, UPGRADE_ENTITY_MAPPING_FILE), '[]');
        expect(() => readMappingFile(dir)).toThrow(/must be a JSON object/);
        fs.writeFileSync(path.join(dir, UPGRADE_ENTITY_MAPPING_FILE), '{');
        expect(() => readMappingFile(dir)).toThrow(/not valid JSON/);
    });
});

describe('the summary of a run', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-channels-'));
        const core = path.join(dir, 'node_modules/@vendure/core');
        fs.outputFileSync(path.join(core, 'index.d.ts'), VENDURE_CORE);
        fs.outputJsonSync(path.join(core, 'package.json'), { name: '@vendure/core', types: 'index.d.ts' });
        fs.outputFileSync(path.join(dir, 'node_modules/typeorm/index.d.ts'), TYPEORM);
        fs.outputJsonSync(path.join(dir, 'tsconfig.json'), {
            compilerOptions: { strict: true, moduleResolution: 'node', experimentalDecorators: true },
            include: ['src'],
        });
        vi.mocked(report.info).mockClear();
    });
    afterEach(() => fs.removeSync(dir));

    const lastWarning = () => vi.mocked(report.warn).mock.calls.at(-1)?.[0];

    // OSS-2095: the second run repeated the counts of the first
    it('counts the comments which are in the files, and those the run added', async () => {
        fs.outputFileSync(path.join(dir, 'src/brand.ts'), brandEntity());
        fs.outputFileSync(
            path.join(dir, 'src/service.ts'),
            `import { RequestContext } from '@vendure/core';
declare const ctx: RequestContext;
// TODO(v4-channels): an earlier version of the codemod wrote this
console.log(ctx.channelId);
const text = 'about // TODO(vendure-v4): in a string';
`,
        );
        fs.outputFileSync(path.join(dir, 'src/me.graphql'), 'query { me { channels { id } } }\n');
        fs.outputJsonSync(path.join(dir, 'vendure-v4-entities.json'), { Brand: 'StoreRecord' });

        await channelsMigration(dir);
        expect(lastWarning()).toContain(
            '4 TODO comments of the v4 codemods in 3 files need a manual update, 3 of them new.',
        );

        // The rewritten entity is no longer found, but its comment is still in the file
        fs.outputFileSync(path.join(dir, 'src/late.ts'), brandEntity().replace('class Brand', 'class Late'));
        await channelsMigration(dir);
        expect(lastWarning()).toContain(
            '5 TODO comments of the v4 codemods in 4 files need a manual update, 1 of them new.',
        );

        vi.mocked(report.info).mockClear();
        await channelsMigration(dir);
        expect(vi.mocked(report.info).mock.calls.at(-1)?.[0]).toContain(
            'Nothing to change. 4 files still have 5 TODO comments of the v4 codemods.',
        );
    });
});
