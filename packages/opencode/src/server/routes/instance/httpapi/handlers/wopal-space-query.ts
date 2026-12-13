import type { FlowStatus, PublicQueries } from "@wopal/wopalspace"

/**
 * Request mapping for the ten development-flow and read-only query operations.
 * HTTP and the trusted-local Worker both call these functions; they only differ
 * in transport registration, so no request mapping or business rule lives in
 * either transport.
 */
export function createQueryHandlers(queries: PublicQueries) {
  const optional = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
    (value === undefined ? {} : { [key]: value }) as { [P in K]?: V }
  return {
    dfCreate: (name: string, payload: Parameters<PublicQueries["df"]["create"]>[1]) => queries.df.create(name, payload),
    dfUpdate: (name: string, payload: Parameters<PublicQueries["df"]["update"]>[1]) => queries.df.update(name, payload),
    dfRemove: (name: string, payload: Parameters<PublicQueries["df"]["remove"]>[1]) => queries.df.remove(name, payload),
    dfStatus: (name: string, query: { nodeId?: string; projectId?: string; status?: FlowStatus }) =>
      queries.df.status(name, {
        ...optional("nodeId", query.nodeId),
        ...optional("projectId", query.projectId),
        ...optional("status", query.status),
      }),
    listIssues: (
      name: string,
      query: {
        projectId?: string
        repository?: string
        state?: "open" | "closed" | "all"
        cursor?: string
        limit?: number
      },
    ) =>
      queries.issues.list(name, {
        ...optional("projectId", query.projectId),
        ...optional("repository", query.repository),
        ...optional("state", query.state),
        ...optional("cursor", query.cursor),
        ...optional("limit", query.limit),
      }),
    viewIssue: (name: string, query: { projectId?: string; repository?: string; number: number }) =>
      queries.issues.view(name, {
        ...optional("projectId", query.projectId),
        ...optional("repository", query.repository),
        number: query.number,
      }),
    listPlans: (
      name: string,
      query: { projectId?: string; planName?: string; source?: string; offset?: number; limit?: number },
    ) =>
      queries.plans.list(name, {
        ...optional("projectId", query.projectId),
        ...optional("planName", query.planName),
        ...optional("source", query.source),
        ...optional("offset", query.offset),
        ...optional("limit", query.limit),
      }),
    viewPlan: (name: string, query: { projectId: string; planName: string }) =>
      queries.plans.view(name, { projectId: query.projectId, planName: query.planName }),
    listProposals: (
      name: string,
      query: {
        projectId?: string
        productId?: string
        class?: string
        status?: string
        lifecycle?: "proposed" | "implemented" | "rejected" | "archived"
        branch?: string
        offset?: number
        limit?: number
      },
    ) =>
      queries.proposals.list(name, {
        ...optional("projectId", query.projectId),
        ...optional("productId", query.productId),
        ...optional("class", query.class),
        ...optional("status", query.status),
        ...optional("lifecycle", query.lifecycle),
        ...optional("branch", query.branch),
        ...optional("offset", query.offset),
        ...optional("limit", query.limit),
      }),
    viewProposal: (
      name: string,
      query: { projectId?: string; productId?: string; proposalName: string; branch?: string },
    ) =>
      queries.proposals.view(name, {
        ...optional("projectId", query.projectId),
        ...optional("productId", query.productId),
        ...optional("branch", query.branch),
        proposalName: query.proposalName,
      }),
  }
}
export type QueryHandlers = ReturnType<typeof createQueryHandlers>
