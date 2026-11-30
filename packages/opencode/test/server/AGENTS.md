---
name: opencode server test rules
description: Server and HttpApi middleware test patterns for test/server
maintenance: Maintain only when a long-lived server/HttpApi test pattern or middleware test convention changes; never record one-off test fixes. Maintaining this file must follow the agent-rules maintenance specification in space-master.
---

# Server Test Guide

Parent package rules in `../../AGENTS.md`, the test-layer/fixture rules in `../AGENTS.md`, and the project Testing Best Practices remain in force. Server-test changes use the canonical rule for deciding when a RED cycle is required; this file only defines server-specific fixtures and protocol mechanics.

Use these patterns for server and HttpApi middleware tests in this directory.

- Prefer focused middleware tests with tiny fake routes over full API route trees when testing routing, context, proxying, or middleware policy.
- Use `testEffect(...)` with `loopbackHttpServer` from `test/fixture/http-server.ts` for the primary in-test server and make relative `HttpClient` requests against it. The listener and client must use the same IPv4 loopback address so another local service cannot receive the request.
- Use tiny `HttpApiBuilder` probe groups that declare the typed middleware under test and expose context such as `WorkspaceRouteContext`, `InstanceRef`, or `WorkspaceRef`.
- Declare middleware in the same order as production when testing interactions, for example `InstanceContextMiddleware` followed by `WorkspaceRoutingMiddleware`.
- For secondary upstream servers, build Effect `NodeHttpServer.layer(...)` into the current test scope with `Layer.build(...)` so the listener stays alive until the test scope exits.
- Avoid `Bun.serve` when testing Effect HTTP middleware. Keep the test in the Effect HTTP stack unless the production path being tested is Bun-specific.
- For WebSocket paths, use `Socket.makeWebSocket(...)` from the test client and assert protocol forwarding or frame relay when relevant.
- Use scoped test layers for flags, database reset, and other global mutable state. Restore flags and reset state in finalizers.
- Use `tmpdirScoped({ git: true })` plus `Project.use.fromDirectory(dir)` for project-backed requests.
- If a test needs persisted state without matching runtime state, keep direct database setup inside a narrowly named helper that explains that state.
- Add comments for non-obvious test topology, especially tests involving both the local test server and a fake upstream server.
