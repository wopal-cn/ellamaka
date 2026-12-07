# Gateway protocol samples

The `upstream/` directory is an unmodified copy of Wopal Gateway's published
`docs/protocol-samples/` at commit
`79f95836def154547ea2edf7bb9863092634a2d6`. Its manifest and support matrix are
versioned test inputs, not a runtime version lock. The HTTP conformance test
consumes both catalogs, every request and response sample, all raw SSE streams,
and the published error envelopes without accessing the adjacent repository.

The model catalog sample follows
`wopal-cn/wopal-gateway`'s `docs/proposals/proposed/feature/2026-11-27-client-model-catalog.md`,
working-tree blob `13388bc8b2de501cf5c17a4ab63a53f60e9e8b2a`. The sample includes an
extended model with all seven selectable efforts and a model with unknown metadata.
The HTTP test also projects an opaque raw model ID, raw protocol and additive fields.

The local SSE sample exercises the client's native Responses event boundary,
including synthetic unknown event and item types. These local fixtures supplement
the published samples with deliberately unknown extensions.
