import type { FlowGraph, FlowNode, FlowStatus } from "../df/graph"
import { createFlowService } from "../df/service"
import { createIssueQuery } from "../issue/query"
import { createPlanQuery } from "../plan/query"
import { createProposalQuery } from "../proposal/query"
import { systemGit, type GitRunner } from "../space"

export type GraphStatus = "ok" | "missing" | "corrupted"
export type ActiveDelivery = {
  id: string
  title: string
  status: FlowNode["status"]
  workflowMode: FlowNode["workflowMode"]
  targetBranch: string | null
}
export type GraphAssociation = {
  graphStatus: GraphStatus
  graphError?: { code: string; message: string }
  nodes: FlowNode[]
}
export interface QuerySpace {
  readonly name: string
  readonly root: string
  readonly branch: string
}
export interface PublicQueryOptions {
  /** Resolves one registered Space by stable name; the trusted host owns this. */
  resolveSpace: (name: string) => QuerySpace
  git?: GitRunner
  wopalHome: string
  /** Trusted GitHub request adapter; injected by the Server host. */
  request: (path: string, cwd: string) => Promise<unknown>
}

const active = (node: FlowNode): ActiveDelivery => ({
  id: node.id,
  title: node.title,
  status: node.status,
  workflowMode: node.workflowMode,
  targetBranch: node.targetBranch,
})
const locatorDeliveries = (nodes: FlowNode[], locator: string): ActiveDelivery[] =>
  nodes.filter((node) => node.source.locator === locator).map(active)
const planDeliveries = (nodes: FlowNode[], projectId: string, planName: string): ActiveDelivery[] =>
  nodes.filter((node) => node.projectId === projectId && node.planIds.includes(planName)).map(active)

/**
 * Read-only composition for the public contract: resolves a registered Space,
 * reads its Flow Graph once per call, and attaches the active deliveries each
 * authoritative entity refers to. Issue, Plan, and Proposal never depend on DF.
 */
export function createPublicQueries(options: PublicQueryOptions) {
  const git = options.git ?? systemGit
  function context(name: string) {
    const space = options.resolveSpace(name)
    return {
      space,
      flow: () => createFlowService({ root: space.root, space: space.name }),
      issues: () => createIssueQuery({ root: space.root, git, request: options.request }),
      plans: () => createPlanQuery({ root: space.root }),
      proposals: () => createProposalQuery({ root: space.root, git, ontologyBranch: space.branch }),
    }
  }
  function association(root: string, space: string): GraphAssociation {
    let graph: FlowGraph
    try {
      graph = createFlowService({ root, space }).status().graph
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "DF_GRAPH_INVALID"
      return {
        graphStatus: "corrupted",
        graphError: { code, message: "Flow Graph could not be read; entity results are unlinked." },
        nodes: [],
      }
    }
    return {
      graphStatus: graph.revision === null ? "missing" : "ok",
      nodes: graph.nodes.filter((node) => node.status !== "done"),
    }
  }
  const envelope = (graph: GraphAssociation) => ({
    graphStatus: graph.graphStatus,
    ...(graph.graphError ? { graphError: graph.graphError } : {}),
  })
  const issueLocator = (item: { repository: { host: string; owner: string; repo: string }; number: number }) =>
    `issue:${item.repository.host}/${item.repository.owner}/${item.repository.repo}#${item.number}`
  const proposalLocator = (item: { projectId?: string; proposalName: string }) =>
    `proposal:${item.projectId}:${item.proposalName}`
  return {
    df: {
      create(name: string, input: Parameters<ReturnType<typeof createFlowService>["create"]>[0]) {
        const space = context(name).space
        return createFlowService({ root: space.root, space: space.name }).create(input)
      },
      update(name: string, input: Parameters<ReturnType<typeof createFlowService>["update"]>[0]) {
        const space = context(name).space
        return createFlowService({ root: space.root, space: space.name }).update(input)
      },
      remove(name: string, input: Parameters<ReturnType<typeof createFlowService>["remove"]>[0]) {
        const space = context(name).space
        return createFlowService({ root: space.root, space: space.name }).remove(input)
      },
      status(name: string, input: { nodeId?: string; projectId?: string; status?: FlowStatus }) {
        const space = context(name).space
        return createFlowService({ root: space.root, space: space.name }).status(input)
      },
    },
    issues: {
      async list(
        name: string,
        input: {
          projectId?: string
          repository?: string
          state?: "open" | "closed" | "all"
          cursor?: string
          limit?: number
        },
      ) {
        const ctx = context(name),
          graph = association(ctx.space.root, ctx.space.name)
        const result = await ctx.issues().list(input)
        return {
          ...result,
          items: result.items.map((item) => ({
            ...item,
            activeDeliveries: locatorDeliveries(graph.nodes, issueLocator(item)),
          })),
          ...envelope(graph),
        }
      },
      async view(name: string, input: { projectId?: string; repository?: string; number: number }) {
        const ctx = context(name),
          graph = association(ctx.space.root, ctx.space.name)
        const item = await ctx.issues().view(input)
        return { ...item, activeDeliveries: locatorDeliveries(graph.nodes, issueLocator(item)), ...envelope(graph) }
      },
    },
    plans: {
      list(
        name: string,
        input: { projectId?: string; planName?: string; source?: string; offset?: number; limit?: number },
      ) {
        const ctx = context(name),
          graph = association(ctx.space.root, ctx.space.name)
        const result = ctx.plans().list(input)
        return {
          ...result,
          items: result.items.map((item) => ({
            ...item,
            activeDeliveries: planDeliveries(graph.nodes, item.projectId, item.planName),
          })),
          ...envelope(graph),
        }
      },
      view(name: string, input: { projectId: string; planName: string }) {
        const ctx = context(name),
          graph = association(ctx.space.root, ctx.space.name)
        const item = ctx.plans().view(input)
        return {
          ...item,
          activeDeliveries: planDeliveries(graph.nodes, item.projectId, item.planName),
          ...envelope(graph),
        }
      },
    },
    proposals: {
      list(
        name: string,
        input: {
          projectId?: string
          productId?: string
          class?: string
          status?: string
          lifecycle?: "proposed" | "implemented" | "rejected" | "archived"
          branch?: string
          offset?: number
          limit?: number
        },
      ) {
        const ctx = context(name),
          graph = association(ctx.space.root, ctx.space.name)
        const result = ctx.proposals().list(input)
        return {
          ...result,
          items: result.items.map((item) => ({
            ...item,
            activeDeliveries: item.projectId ? locatorDeliveries(graph.nodes, proposalLocator(item)) : [],
          })),
          ...envelope(graph),
        }
      },
      view(name: string, input: { projectId?: string; productId?: string; proposalName: string; branch?: string }) {
        const ctx = context(name),
          graph = association(ctx.space.root, ctx.space.name)
        const item = ctx.proposals().view(input)
        return {
          ...item,
          activeDeliveries: item.projectId ? locatorDeliveries(graph.nodes, proposalLocator(item)) : [],
          ...envelope(graph),
        }
      },
    },
  }
}

export type PublicQueries = ReturnType<typeof createPublicQueries>
export type { FlowStatus }
