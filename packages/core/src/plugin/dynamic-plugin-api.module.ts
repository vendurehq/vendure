import { DynamicModule, Provider } from '@nestjs/common';
import { MetadataScanner } from '@nestjs/core';
import { RESOLVER_NAME_METADATA, RESOLVER_PROPERTY_METADATA, RESOLVER_TYPE_METADATA } from '@nestjs/graphql';
import { Type } from '@vendure/common/lib/shared-types';
import { notNullOrUndefined } from '@vendure/common/lib/shared-utils';

import { getConfig } from '../config/config-helpers';

import { getModuleMetadata, graphQLResolversFor, isDynamicModule } from './plugin-metadata';

const dynamicApiModuleClassMap: { [name: string]: Type<any> } = {};
const ROOT_TYPES = ['Query', 'Mutation', 'Subscription'];
/**
 * Set by `@Resolver()` of @nestjs/graphql 14.2 when the type was given as a class reference
 * (`@Resolver(() => Type)`); not exported by the package.
 */
const RESOLVER_TYPE_REFERENCE_METADATA = 'graphql:resolver_type_reference';

/**
 * This function dynamically creates a Nest module to house any GraphQL resolvers defined by
 * any configured plugins.
 */
export function createDynamicGraphQlModulesForPlugins(apiType: 'shop' | 'admin'): DynamicModule[] {
    return getConfig()
        .plugins.map(plugin => {
            const pluginModule = isDynamicModule(plugin) ? plugin.module : plugin;
            const resolvers = graphQLResolversFor(plugin, apiType) || [];

            if (resolvers.length) {
                const className = dynamicClassName(pluginModule, apiType);
                dynamicApiModuleClassMap[className] = class {};
                Object.defineProperty(dynamicApiModuleClassMap[className], 'name', { value: className });
                const { imports } = getModuleMetadata(pluginModule);
                return {
                    module: dynamicApiModuleClassMap[className],
                    imports: [pluginModule, ...imports],
                    providers: [...resolvers],
                };
            }
        })
        .filter(notNullOrUndefined);
}

/**
 * Returns the built-in resolvers of an API as providers, leaving out each handler that a plugin
 * resolver of the same API also declares, so that the plugin's handler resolves that query,
 * mutation or field (see "Override built-in resolvers" in the developer guide).
 *
 * Up to @nestjs/graphql 14.1 the handler found last was used, which was the plugin's. Since 14.2,
 * two handlers for one field on classes that do not extend one another stop the server from
 * starting. A built-in resolver with overridden handlers is therefore provided as a subclass in
 * which those methods carry no resolver metadata. The methods still call the built-in ones, so
 * code that injects the built-in resolver and calls them directly behaves as before.
 */
export function withPluginResolverOverrides(
    apiType: 'shop' | 'admin',
    builtInResolvers: Array<Type<any>>,
): Provider[] {
    const pluginFields = new Set(
        getConfig()
            .plugins.flatMap(plugin => graphQLResolversFor(plugin, apiType) || [])
            .flatMap(resolver => getResolvedFields(resolver).map(({ field }) => field)),
    );
    return builtInResolvers.map(resolver => {
        const overridden = getResolvedFields(resolver).filter(({ field }) => pluginFields.has(field));
        if (!overridden.length) {
            return resolver;
        }
        const withoutOverridden = class extends resolver {};
        Object.defineProperty(withoutOverridden, 'name', { value: resolver.name });
        for (const { methodName } of overridden) {
            const builtInMethod = resolver.prototype[methodName];
            Object.defineProperty(withoutOverridden.prototype, methodName, {
                value(this: unknown, ...args: any[]) {
                    return builtInMethod.apply(this, args);
                },
                writable: true,
                configurable: true,
            });
        }
        return { provide: resolver, useClass: withoutOverridden };
    });
}

/**
 * The "Type.field" keys of the GraphQL handlers a resolver class declares, read the way
 * @nestjs/graphql reads them: the type from the method or else the class, the name from the
 * method's metadata or else the method name. A method without a decorator is a handler only in a
 * class resolving a root type given by name, not by a class reference.
 */
export function getResolvedFields(resolver: Type<any>): Array<{ field: string; methodName: string }> {
    const classType = Reflect.getMetadata(RESOLVER_TYPE_METADATA, resolver);
    return new MetadataScanner()
        .getAllMethodNames(resolver.prototype)
        .map(methodName => {
            const handler = resolver.prototype[methodName];
            const methodType = Reflect.getMetadata(RESOLVER_TYPE_METADATA, handler);
            const isField = !!Reflect.getMetadata(RESOLVER_PROPERTY_METADATA, handler);
            const type = methodType ?? classType;
            const isTypeReference = !!Reflect.getMetadata(
                RESOLVER_TYPE_REFERENCE_METADATA,
                methodType ? handler : resolver,
            );
            if (!type || (!methodType && !isField && (isTypeReference || !ROOT_TYPES.includes(type)))) {
                return;
            }
            const name = Reflect.getMetadata(RESOLVER_NAME_METADATA, handler) ?? methodName;
            return { field: `${String(type)}.${String(name)}`, methodName };
        })
        .filter(notNullOrUndefined);
}

function dynamicClassName(module: Type<any>, apiType: 'shop' | 'admin'): string {
    return module.name + 'Dynamic' + (apiType === 'shop' ? 'Shop' : 'Admin') + 'Module';
}
