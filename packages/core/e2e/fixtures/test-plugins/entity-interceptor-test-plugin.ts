import { OnApplicationBootstrap } from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    Ctx,
    EventBus,
    ID,
    PluginCommonModule,
    RequestContext,
    Transaction,
    TransactionalConnection,
    VendureEntity,
    VendureEvent,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';
import { Column, DeepPartial, Entity } from 'typeorm';

@Entity()
export class InterceptedNote extends VendureEntity {
    constructor(input?: DeepPartial<InterceptedNote>) {
        super(input);
    }

    @Column()
    value: string;
}

export const PUBLISH_EVENT_VALUE = 'publishes-event';
export const WRITTEN_BY_EVENT_SUBSCRIBER_VALUE = 'written-by-event-subscriber';

class InterceptedNoteCreatedEvent extends VendureEvent {
    constructor(public ctx: RequestContext) {
        super();
    }
}

@Resolver()
class ShopInterceptedNoteResolver {
    constructor(
        protected connection: TransactionalConnection,
        private eventBus: EventBus,
    ) {}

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
            if (value === PUBLISH_EVENT_VALUE) {
                await this.eventBus.publish(new InterceptedNoteCreatedEvent(ctx));
            }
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
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [InterceptedNote],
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
                updateInterceptedNote(id: ID!, value: String!): InterceptedNote!
                deleteInterceptedNote(id: ID!): Boolean!
            }
        `,
        resolvers: [InterceptedNoteResolver],
    },
})
export class EntityInterceptorTestPlugin implements OnApplicationBootstrap {
    constructor(
        private connection: TransactionalConnection,
        private eventBus: EventBus,
    ) {}

    onApplicationBootstrap() {
        this.eventBus
            .ofType(InterceptedNoteCreatedEvent)
            .subscribe(event =>
                this.connection
                    .getRepository(event.ctx, InterceptedNote)
                    .save(new InterceptedNote({ value: WRITTEN_BY_EVENT_SUBSCRIBER_VALUE })),
            );
    }
}
