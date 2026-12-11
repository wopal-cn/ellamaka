---
name: session llm runtime boundaries
description: Adapter boundaries behind the opencode session LLM service
maintenance: Maintain only when a long-lived adapter boundary behind the session LLM service changes; never record one-off implementation facts. Maintaining this file must follow the agent-rules maintenance specification in space-master.
---

# Session LLM Runtime Boundaries

Inherit [opencode package rules](../../../AGENTS.md) and the assembled Testing Best Practices, including its TDD applicability rule. Assert runtime selection, request and response mapping, tool dispatch, and persisted outcomes at their owning boundaries.

The Session LLM service selects the `wopal` path before resolving an AI SDK language model. Project Gateway history from session parts and preserve runtime IDs and reasoning replay only within the matching model and connection scope. Keep tool validation, authorization, execution, and result handling in the Session runtime.

The private Ellamaka LLM package owns shared event and usage semantics and the native Responses adapter. The AI SDK adapter maps existing Provider streams into the same events. Provider-specific request transforms belong to the existing AI SDK path.

Maintain the behavior and credential boundaries in [Ellamaka DESIGN](../../../../../docs/DESIGN.md#interfaces-and-contracts) (and Auth storage boundaries in `## Data and State Model`).
