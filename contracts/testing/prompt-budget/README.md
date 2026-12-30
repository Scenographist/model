# Rendered prompt budget fixtures

Run `node bin/run-tests.mjs tests/runtime/prompt-budget.test.ts tests/runtime/gateway.test.ts tests/service/{service,tools}.test.ts` from the repository root.

The assembler estimates size before signing. The service builds a complete prompt from the signed instruction, protected context, allowed tool descriptions and current tool results. The gateway counts the submitted prompt through the loaded and identified backend, checks the input limit and output reserve, and rejects a different input count on the final event. When usage cannot be attributed, the response exposes no usage from that round. Earlier verified rounds retain their usage.

The controls use Unicode scalars and a five-token template allowance as a deterministic tokenizer double. They exercise the first and expanded second round and test both sides of each limit. These counts establish contract behavior. A model tokenizer, device or real runtime still requires its own parity and admission evidence.
