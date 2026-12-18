import { ModuleResolutionKind, Project, ScriptTarget, ts } from 'ts-morph';
import { describe, expect, it } from 'vitest';

import { ServiceRef } from '../../../shared/service-ref.js';

import { scaffoldJobQueue } from './add-job-queue.js';

/**
 * The declarations the scaffolded job queue uses, with the signatures of the real packages, so
 * that the test compiles the generated code without building them.
 */
const DECLARATIONS: Record<string, string> = {
    '/node_modules/@vendure/core/index.d.ts': `
export type ID = string | number;
export declare class Product { id: ID }
export declare class TransactionalConnection {
    getRepository(ctx: RequestContext, entity: any): { findOne(options: any): Promise<any> };
}
export type SerializedRequestContext = { _channel: unknown };
export declare class RequestContext { serialize(): SerializedRequestContext }
export declare class RequestContextService {
    deserialize(serialized: SerializedRequestContext): Promise<RequestContext>;
}
export declare class Job<T> { data: T; state: string; setProgress(percent: number): void }
export declare class JobQueue<T> { add(data: T): Promise<Job<T>> }
export declare class JobQueueService {
    createQueue<T>(options: { name: string; process: (job: Job<T>) => Promise<any> }): Promise<JobQueue<T>>;
}
`,
    '/node_modules/@vendure/common/lib/generated-types.d.ts': `
export declare enum JobState { CANCELLED = 'CANCELLED' }
`,
    // From @types/node in a real project
    '/globals.d.ts': `
declare function setTimeout(callback: (...args: any[]) => void, ms?: number): unknown;
`,
    '/node_modules/@nestjs/common/index.d.ts': `
export declare function Injectable(): ClassDecorator;
export interface OnModuleInit { onModuleInit(): any }
`,
};

// The service as `vendure add` scaffolds it, see templates/basic-service.template.ts
const SERVICE = `import { Injectable } from '@nestjs/common';
import { ID, Product, RequestContext, TransactionalConnection } from '@vendure/core';

@Injectable()
export class MyService {
    constructor(private connection: TransactionalConnection) {}

    async exampleMethod(ctx: RequestContext, id: ID) {
        const result = await this.connection.getRepository(ctx, Product).findOne({ where: { id } });
        return result;
    }
}
`;

describe('scaffoldJobQueue', () => {
    it('generates a job queue which compiles', () => {
        const project = new Project({
            useInMemoryFileSystem: true,
            compilerOptions: {
                // As in the tsconfig of a project made by @vendure/create
                strict: true,
                strictPropertyInitialization: false,
                target: ScriptTarget.ES2020,
                moduleResolution: ModuleResolutionKind.Node10,
                experimentalDecorators: true,
                lib: ['lib.es2020.d.ts'],
            },
        });
        for (const [path, content] of Object.entries(DECLARATIONS)) {
            project.createSourceFile(path, content);
        }
        const sourceFile = project.createSourceFile('/src/my.service.ts', SERVICE);

        scaffoldJobQueue(new ServiceRef(sourceFile.getClassOrThrow('MyService')), 'my-job');

        const text = sourceFile.getFullText();
        expect(text).toContain('await this.requestContextService.deserialize(job.data.ctx)');
        expect(text).toContain('private requestContextService: RequestContextService');
        const diagnostics = sourceFile
            .getPreEmitDiagnostics()
            .map(
                d =>
                    `${d.getLineNumber() ?? ''}: ${ts.flattenDiagnosticMessageText(d.compilerObject.messageText, '\n')}`,
            );
        expect(diagnostics).toEqual([]);
    });
});
