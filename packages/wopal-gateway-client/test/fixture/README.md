# Gateway protocol samples

The `upstream/` directory is an unmodified copy of Wopal Gateway's published
`docs/protocol-samples/` from `feat/client-model-metadata` at commit
`ac855634532b9a94c43369055522ad327aab2282`. Its manifest and support matrix are
versioned test inputs, not a runtime version lock. The HTTP conformance test
consumes both catalogs, every request and response sample, all raw SSE streams,
and the published error envelopes without accessing the adjacent repository.

The model catalog sample follows
`wopal-cn/wopal-gateway`'s `docs/proposals/proposed/architecture/2026-12-09-client-model-metadata.md`,
publishing top-level `context_window`, `max_output_tokens`, `input_modalities`,
fixed 7-level `effort.supported_levels`, and optional `capabilities` (`compact`,
`temperature`, `top_p`) directly on each catalog entry without a `wopal` wrapper.
The HTTP test also projects an opaque raw model ID, raw protocol, and additive
unknown extensions.

The local SSE sample exercises the client's native Responses event boundary,
including synthetic unknown event and item types. These local fixtures supplement
the published samples with deliberately unknown extensions.
