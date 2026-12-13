// oxlint-disable typescript-eslint/no-unsafe-type-assertion -- tests inspect the dynamic generated OpenAPI document.
import { describe, expect, expectTypeOf, test } from "bun:test"
import { publicOpenApi, serverOpenApi } from "../../src/server/routes/instance/httpapi/openapi"
import Ajv2020 from "ajv/dist/2020"
import type { Df } from "@wopal/ellamaka-sdk/v2/gen/sdk"
import type { BadRequestError, WopalSpaceSpaceDfCreateErrors } from "@wopal/ellamaka-sdk/v2/gen/types"

type Operation = { operationId?: string; description?: string; [key: string]: unknown }
type Paths = Record<string, Partial<Record<"get" | "post" | "put" | "patch" | "delete", Operation>>>

type DocumentationSchema = {
  $ref?: string
  description?: string
  properties?: Record<string, DocumentationSchema>
  items?: DocumentationSchema
  anyOf?: DocumentationSchema[]
  oneOf?: DocumentationSchema[]
  allOf?: DocumentationSchema[]
}

describe("complete server API documentation", () => {
  test("documents public APIs and the private App BFF while keeping the SDK contract public", () => {
    const publicSpec = publicOpenApi()
    const serverSpec = serverOpenApi()
    const publicPaths = publicSpec.paths as Paths
    const serverPaths = serverSpec.paths as Paths
    for (const [path, item] of Object.entries(publicPaths)) {
      for (const [method, operation] of Object.entries(item)) {
        if (!["get", "post", "put", "patch", "delete"].includes(method)) continue
        const documented = serverPaths[path]?.[method as keyof typeof item]
        expect(documented).toEqual(operation)
        expect(documented?.["x-ellamaka-audience"]).toBe("public-platform")
      }
    }
    expect(publicPaths["/workbench/session-tree"]).toBeUndefined()
    expect(publicPaths["/doc"]?.get?.["x-ellamaka-audience"]).toBe("public-platform")
    expect(serverPaths["/workbench/session-tree"]?.get?.["x-ellamaka-audience"]).toBe("official-app")
    expect(serverPaths["/workbench/sessions"]?.post?.["x-ellamaka-audience"]).toBe("official-app")
  })

  test("every documented operation identifies its purpose, compatibility and authentication boundary", () => {
    const spec = serverOpenApi()
    const ids = new Set<string>()
    for (const item of Object.values(spec.paths as Paths))
      for (const [method, operation] of Object.entries(item)) {
        if (!["get", "post", "put", "patch", "delete"].includes(method) || !operation) continue
        expect(operation.operationId).toBeTruthy()
        expect(ids.has(operation.operationId!)).toBe(false)
        ids.add(operation.operationId!)
        expect(operation.description).toBeTruthy()
        expect(operation["x-ellamaka-compatibility"]).toBeTruthy()
        expect(operation["x-ellamaka-authentication"]).toBeTruthy()
      }
  })

  test("public and server documentation publish unique tag names", () => {
    for (const spec of [publicOpenApi(), serverOpenApi()]) {
      const names = spec.tags.map((tag) => tag.name)
      expect(names).toContain("wopal-space")
      expect(names).toContain("pty")
      expect(new Set(names).size).toBe(names.length)
    }
  })

  test("generated flat DF methods require the fields declared by their request body", () => {
    type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T]
    type Create = Parameters<Df["create"]>[0]
    type Update = Parameters<Df["update"]>[0]
    type Remove = Parameters<Df["remove"]>[0]
    type Patch = Extract<Update["changes"][number], { op: "node.patch" }>["patch"]
    expectTypeOf<Pick<Patch, "targetBranch" | "planIds">>().toEqualTypeOf<{
      targetBranch?: string | null
      planIds?: string[]
    }>()
    expectTypeOf<Update["expectedRevision"]>().toEqualTypeOf<string | null>()
    const required = {
      create: {
        name: true,
        id: true,
        projectId: true,
        title: true,
        workflowMode: true,
        source: true,
        expectedRevision: true,
        confirm: true,
      },
      update: { name: true, expectedRevision: true, changes: true, confirm: true },
      remove: { name: true, id: true, expectedRevision: true, reason: true, confirm: true },
    } satisfies {
      create: Record<RequiredKeys<Create>, true>
      update: Record<RequiredKeys<Update>, true>
      remove: Record<RequiredKeys<Remove>, true>
    }
    expect(Object.keys(required.create)).toHaveLength(8)
  })

  test("flow and query operations preserve required inputs and document their public schemas", () => {
    const spec = publicOpenApi() as unknown as {
      paths: Record<string, Record<string, any>>
      components: { schemas: Record<string, DocumentationSchema> }
    }
    const endpoints = [
      ["post", "df/create", 409, "DF_NODE_CONFLICT"],
      ["post", "df/update", 409, "DF_REVISION_CONFLICT"],
      ["post", "df/remove", 404, "DF_NODE_NOT_FOUND"],
      ["get", "df/status", 409, "DF_GRAPH_INVALID"],
      ["get", "issues", 403, "ISSUE_AUTH_REQUIRED"],
      ["get", "issues/view", 409, "ISSUE_REPO_AMBIGUOUS"],
      ["get", "plans", 400, "PLAN_SCOPE_INVALID"],
      ["get", "plans/view", 409, "PLAN_AMBIGUOUS"],
      ["get", "proposals", 400, "PROPOSAL_SCOPE_INVALID"],
      ["get", "proposals/view", 409, "PROPOSAL_AMBIGUOUS"],
    ] as const
    const ajv = new Ajv2020({ strict: false })
    const seen = new Set<DocumentationSchema>()
    let fields = 0
    function checkFields(schema: DocumentationSchema, context: string) {
      if (seen.has(schema)) return
      seen.add(schema)
      if (schema.$ref) {
        const component = spec.components.schemas[schema.$ref.replace("#/components/schemas/", "")]
        expect(component, context).toBeDefined()
        checkFields(component, context)
      }
      for (const [name, field] of Object.entries(schema.properties ?? {})) {
        expect(field.description?.trim(), `${context}.${name}`).toBeTruthy()
        fields++
        checkFields(field, `${context}.${name}`)
      }
      if (schema.items) checkFields(schema.items, `${context}[]`)
      for (const part of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])])
        checkFields(part, context)
    }
    for (const [method, route, status, code] of endpoints) {
      const operation = spec.paths[`/wopal-space/spaces/{name}/${route}`]?.[method]
      expect(operation, route).toBeDefined()
      expect(operation.parameters.length, route).toBeGreaterThan(0)
      for (const parameter of operation.parameters) {
        expect(parameter.description?.trim(), `${route} ${parameter.name}`).toBeTruthy()
        expect(parameter.example, `${route} ${parameter.name}`).not.toBe("example")
      }
      if (method === "post") {
        expect(operation.requestBody?.required, route).toBe(true)
        const body = operation.requestBody.content["application/json"]
        expect(body.example.confirm, route).toBe(true)
        expect(body.schema.required, route).toContain("expectedRevision")
        expect(body.schema.required, route).toContain("confirm")
        if (route === "df/create") expect(body.example.expectedRevision).toBeNull()
        if (route === "df/update") expect(body.example.changes.length).toBeGreaterThan(0)
        checkFields(body.schema, route)
      }
      if (route === "issues" || route === "issues/view") {
        const scope = operation.parameters.find((parameter: { name: string }) => parameter.name === "projectId")
        expect(scope?.description, route).toContain(".wopal is not supported")
      }
      expect(operation.responses[status]?.description, route).toContain(code)
      const validateBadRequest = ajv.compile({
        ...operation.responses["400"].content["application/json"].schema,
        components: spec.components,
      })
      expect(
        validateBadRequest({ name: "BadRequest", data: { message: "Required field", kind: "Payload" } }),
        route,
      ).toBe(true)
      expect(validateBadRequest({ code: "DF_REFERENCE_INVALID", message: "Invalid input" }), route).toBe(true)
      expect(validateBadRequest({ _tag: "InvalidRequestError", message: "Required field" }), route).toBe(false)
      checkFields(operation.responses["200"].content["application/json"].schema, route)
    }
    expect(fields).toBeGreaterThan(50)
    expect(spec.paths["/wopal-space/spaces/{name}/sync"].post.requestBody.required).toBeUndefined()
  })

  test("generated flow SDK uses the BadRequest wire type for decoding errors", () => {
    type RequestError = WopalSpaceSpaceDfCreateErrors[400]
    expectTypeOf<Extract<RequestError, { name: "BadRequest" }>>().toEqualTypeOf<BadRequestError>()
    expectTypeOf<Extract<RequestError, { _tag: "InvalidRequestError" }>>().toBeNever()
  })

  test("detail curl examples supply enough scope to select one result", () => {
    const spec = serverOpenApi() as unknown as { paths: Record<string, Record<string, any>> }
    for (const [route, keys] of [
      ["issues/view", ["projectId", "number"]],
      ["plans/view", ["projectId", "planName"]],
      ["proposals/view", ["projectId", "proposalName"]],
    ] as const) {
      const source = spec.paths[`/wopal-space/spaces/{name}/${route}`].get["x-codeSamples"][0].source
      const url = new URL(source.match(/--url '([^']+)'/)?.[1] ?? "")
      for (const key of keys) expect(url.searchParams.get(key), `${route} ${key}`).toBeTruthy()
    }
  })

  test("PTY connection is documented as a WebSocket upgrade rather than a JSON response", () => {
    const spec = serverOpenApi() as unknown as { paths: Record<string, Record<string, any>> }
    const operation = spec.paths["/pty/{ptyID}/connect"].get
    expect(operation.responses["101"]).toBeDefined()
    expect(operation.responses["200"]).toBeUndefined()
    expect(operation["x-codeSamples"][0].source).toContain("connect-token")
    expect(operation["x-codeSamples"][0].source).toContain("WebSocket")
  })

  test("every JSON request and success example satisfies its declared schema", () => {
    const spec = serverOpenApi() as unknown as {
      paths: Record<string, Record<string, any>>
      components: Record<string, unknown>
    }
    const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false })
    const discoverySchema = spec.paths["/doc"].get.responses["200"].content["application/json"].schema
    const validateDocument = ajv.compile({ ...discoverySchema, components: spec.components })
    if (!validateDocument(spec)) throw new Error(`GET /doc: ${ajv.errorsText(validateDocument.errors)}`)
    let checked = 0
    for (const [path, item] of Object.entries(spec.paths))
      for (const [method, operation] of Object.entries(item)) {
        if (!["get", "post", "put", "patch", "delete"].includes(method)) continue
        expect(operation["x-codeSamples"]?.[0]?.source).toBeTruthy()
        expect(operation["x-codeSamples"][0].source).not.toContain("...")
        for (const parameter of operation.parameters ?? []) {
          if (!parameter.schema) continue
          expect(parameter).toHaveProperty("example")
          const validate = ajv.compile({ ...parameter.schema, components: spec.components })
          if (!validate(parameter.example))
            throw new Error(`${method} ${path} ${parameter.name}: ${ajv.errorsText(validate.errors)}`)
        }
        const content = [
          operation.requestBody?.content?.["application/json"],
          ...Object.entries(operation.responses ?? {})
            .filter(([status]) => status.startsWith("2"))
            .map(([, response]: [string, any]) => response.content?.["application/json"]),
        ]
        for (const entry of content) {
          if (!entry?.schema) continue
          expect(entry).toHaveProperty("example")
          const validate = ajv.compile({ ...entry.schema, components: spec.components })
          if (!validate(entry.example)) throw new Error(`${method} ${path}: ${ajv.errorsText(validate.errors)}`)
          checked++
        }
      }
    expect(checked).toBeGreaterThan(100)
  })
})
