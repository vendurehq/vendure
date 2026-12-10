import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    Ctx,
    ID,
    PluginCommonModule,
    RequestContext,
    Transaction,
    TransactionalConnection,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';
import { ChildEntity, Column, DeepPartial, DeleteDateColumn, Entity, TableInheritance } from 'typeorm';

export class InterceptedNoteStats {
    @Column({ default: 0 })
    hits: number;
}

@Entity()
export class InterceptedNote extends VendureEntity {
    constructor(input?: DeepPartial<InterceptedNote>) {
        super(input);
    }

    @Column()
    value: string;

    @DeleteDateColumn({ nullable: true })
    deletedAt: Date | null;

    @Column({ type: 'int', nullable: true })
    count: number | null;

    @Column(type => InterceptedNoteStats)
    stats: InterceptedNoteStats;
}

@Entity()
@TableInheritance({ column: { type: 'varchar', name: 'type' } })
export class InterceptedEvent extends VendureEntity {
    constructor(input?: DeepPartial<InterceptedEvent>) {
        super(input);
    }

    @Column()
    value: string;
}

@ChildEntity()
export class InterceptedSubEvent extends InterceptedEvent {}

@Resolver()
class ShopInterceptedNoteResolver {
    constructor(protected connection: TransactionalConnection) {}

    @Transaction()
    @Mutation()
    async createInterceptedNotes(@Ctx() ctx: RequestContext, @Args() { values }: { values: string[] }) {
        const notes: InterceptedNote[] = [];
        for (const value of values) {
            notes.push(
                await this.connection
                    .getRepository(ctx, InterceptedNote)
                    .save(new InterceptedNote({ value })),
            );
        }
        return notes;
    }
}

@Resolver()
class InterceptedNoteResolver extends ShopInterceptedNoteResolver {
    @Query()
    interceptedNotes(@Ctx() ctx: RequestContext) {
        return this.connection.getRepository(ctx, InterceptedNote).find({ order: { id: 'ASC' } });
    }

    @Query()
    interceptedNoteSavedByQuery(@Ctx() ctx: RequestContext, @Args() { value }: { value: string }) {
        return this.connection.withTransaction(ctx, txCtx =>
            this.connection.getRepository(txCtx, InterceptedNote).save(new InterceptedNote({ value })),
        );
    }

    @Mutation()
    createInterceptedNoteWithoutTransaction(
        @Ctx() ctx: RequestContext,
        @Args() { value }: { value: string },
    ) {
        return this.connection.getRepository(ctx, InterceptedNote).save(new InterceptedNote({ value }));
    }

    @Transaction('manual')
    @Mutation()
    createInterceptedNoteBeforeManualTransaction(
        @Ctx() ctx: RequestContext,
        @Args() { value }: { value: string },
    ) {
        return this.connection.getRepository(ctx, InterceptedNote).save(new InterceptedNote({ value }));
    }

    @Transaction()
    @Mutation()
    async updateInterceptedNote(
        @Ctx() ctx: RequestContext,
        @Args() { id, value }: { id: ID; value: string },
    ) {
        const note = await this.connection.getEntityOrThrow(ctx, InterceptedNote, id);
        note.value = value;
        return this.connection.getRepository(ctx, InterceptedNote).save(note);
    }

    @Transaction()
    @Mutation()
    async deleteInterceptedNote(@Ctx() ctx: RequestContext, @Args() { id }: { id: ID }) {
        const note = await this.connection.getEntityOrThrow(ctx, InterceptedNote, id);
        await this.connection.getRepository(ctx, InterceptedNote).remove(note);
        return true;
    }

    @Transaction()
    @Mutation()
    async bulkDeleteInterceptedNotes(@Ctx() ctx: RequestContext, @Args() { value }: { value: string }) {
        await this.connection.getRepository(ctx, InterceptedNote).delete({ value });
        return true;
    }

    @Transaction()
    @Mutation()
    async softRemoveInterceptedNote(@Ctx() ctx: RequestContext, @Args() { id }: { id: ID }) {
        const note = await this.connection.getEntityOrThrow(ctx, InterceptedNote, id);
        await this.connection.getRepository(ctx, InterceptedNote).softRemove(note);
        return true;
    }

    @Transaction()
    @Mutation()
    async recoverInterceptedNote(@Ctx() ctx: RequestContext, @Args() { id }: { id: ID }) {
        const repository = this.connection.getRepository(ctx, InterceptedNote);
        const note = await repository.findOneOrFail({ where: { id }, withDeleted: true });
        await repository.recover(note);
        return true;
    }

    @Transaction()
    @Mutation()
    async bulkRenameInterceptedNotes(
        @Ctx() ctx: RequestContext,
        @Args() { from, to }: { from: string; to: string },
    ) {
        await this.connection.getRepository(ctx, InterceptedNote).update({ value: from }, { value: to });
        return true;
    }

    @Transaction()
    @Mutation()
    async incrementInterceptedNotes(
        @Ctx() ctx: RequestContext,
        @Args() { value, propertyPath, by }: { value: string; propertyPath: string; by: number },
    ) {
        await this.connection.getRepository(ctx, InterceptedNote).increment({ value }, propertyPath, by);
        return true;
    }

    @Transaction()
    @Mutation()
    async createInterceptedNoteInContextFreeTransaction(
        @Ctx() ctx: RequestContext,
        @Args() { value }: { value: string },
    ) {
        await this.connection.withTransaction(transactionCtx =>
            this.connection
                .getRepository(transactionCtx, InterceptedNote)
                .save(new InterceptedNote({ value })),
        );
        return true;
    }

    @Transaction()
    @Mutation()
    async insertInterceptedSubEventThroughParent(
        @Ctx() ctx: RequestContext,
        @Args() { value }: { value: string },
    ) {
        await this.connection
            .getRepository(ctx, InterceptedEvent)
            .insert({ value, type: 'InterceptedSubEvent' } as DeepPartial<InterceptedEvent>);
        return true;
    }

    @Transaction()
    @Mutation()
    async renameInterceptedNotesWithQueryBuilder(
        @Ctx() ctx: RequestContext,
        @Args() { from, to }: { from: string; to: string },
    ) {
        await this.connection
            .getRepository(ctx, InterceptedNote)
            .createQueryBuilder()
            .update()
            .set({ value: to })
            .where({ value: from })
            .execute();
        return true;
    }

    @Transaction()
    @Mutation()
    async createInterceptedNotesIgnoringRejection(
        @Ctx() ctx: RequestContext,
        @Args() { value, rejected }: { value: string; rejected: string },
    ) {
        const repository = this.connection.getRepository(ctx, InterceptedNote);
        await repository.save(new InterceptedNote({ value }));
        try {
            await repository.save(new InterceptedNote({ value: rejected }));
        } catch {
            return false;
        }
        return true;
    }

    @Transaction('manual')
    @Mutation()
    async commitInterceptedNotesAfterIgnoredRejection(
        @Ctx() ctx: RequestContext,
        @Args() { value, rejected }: { value: string; rejected: string },
    ) {
        await this.connection.startTransaction(ctx);
        const repository = this.connection.getRepository(ctx, InterceptedNote);
        await repository.save(new InterceptedNote({ value }));
        await repository.save(new InterceptedNote({ value: rejected })).catch(() => undefined);
        await this.connection.commitOpenTransaction(ctx);
        return true;
    }

    @Transaction()
    @Mutation()
    async createInterceptedNotesRecoveringInNestedTransaction(
        @Ctx() ctx: RequestContext,
        @Args() { value, rejected }: { value: string; rejected: string },
    ) {
        await this.connection.getRepository(ctx, InterceptedNote).save(new InterceptedNote({ value }));
        try {
            await this.connection.withTransaction(ctx, nestedCtx =>
                this.connection
                    .getRepository(nestedCtx, InterceptedNote)
                    .save(new InterceptedNote({ value: rejected })),
            );
        } catch {
            return false;
        }
        return true;
    }

    @Transaction()
    @Mutation()
    async createInterceptedNoteThroughRawConnection(@Args() { value }: { value: string }) {
        await this.connection.rawConnection
            .getRepository(InterceptedNote)
            .save(new InterceptedNote({ value }));
        return true;
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [InterceptedNote, InterceptedEvent, InterceptedSubEvent],
    shopApiExtensions: {
        schema: gql`
            type InterceptedNote {
                id: ID!
                value: String!
            }
            extend type Mutation {
                createInterceptedNotes(values: [String!]!): [InterceptedNote!]!
            }
        `,
        resolvers: [ShopInterceptedNoteResolver],
    },
    adminApiExtensions: {
        schema: gql`
            type InterceptedNote {
                id: ID!
                value: String!
            }
            extend type Query {
                interceptedNotes: [InterceptedNote!]!
                interceptedNoteSavedByQuery(value: String!): InterceptedNote!
            }
            extend type Mutation {
                createInterceptedNotes(values: [String!]!): [InterceptedNote!]!
                createInterceptedNoteWithoutTransaction(value: String!): InterceptedNote!
                createInterceptedNoteBeforeManualTransaction(value: String!): InterceptedNote!
                updateInterceptedNote(id: ID!, value: String!): InterceptedNote!
                deleteInterceptedNote(id: ID!): Boolean!
                bulkDeleteInterceptedNotes(value: String!): Boolean!
                renameInterceptedNotesWithQueryBuilder(from: String!, to: String!): Boolean!
                createInterceptedNoteThroughRawConnection(value: String!): Boolean!
                createInterceptedNotesIgnoringRejection(value: String!, rejected: String!): Boolean!
                commitInterceptedNotesAfterIgnoredRejection(value: String!, rejected: String!): Boolean!
                createInterceptedNotesRecoveringInNestedTransaction(
                    value: String!
                    rejected: String!
                ): Boolean!
                softRemoveInterceptedNote(id: ID!): Boolean!
                recoverInterceptedNote(id: ID!): Boolean!
                bulkRenameInterceptedNotes(from: String!, to: String!): Boolean!
                incrementInterceptedNotes(value: String!, propertyPath: String!, by: Int!): Boolean!
                createInterceptedNoteInContextFreeTransaction(value: String!): Boolean!
                insertInterceptedSubEventThroughParent(value: String!): Boolean!
            }
        `,
        resolvers: [InterceptedNoteResolver],
    },
})
export class EntityInterceptorTestPlugin {}
