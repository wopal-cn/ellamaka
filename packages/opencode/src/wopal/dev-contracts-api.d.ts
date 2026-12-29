import type { Schema } from "effect"

export declare function generateOpenApiJson(): Promise<string>
export declare function serverOpenApi(): object
export declare function appBffOpenApi(): object
export declare function configSchema(): Promise<Schema.Top>
export declare function tuiSchema(): Promise<Schema.Top>
