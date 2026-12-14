# Source guide

Start with the [architecture walkthrough](../docs/ARCHITECTURE.md) for an end-to-end message journey, data boundaries and recovery semantics.

| Change                                     | Start here                       | Verify alongside                       |
| ------------------------------------------ | -------------------------------- | -------------------------------------- |
| Desktop startup or authenticated HTTP      | [app](app/README.md)             | [policy](policy/README.md)             |
| Command or persistence contracts           | [studio](studio/README.md)       | [store](store/README.md)               |
| Streaming, cancellation or model selection | [execution](execution/README.md) | [inference](inference/README.md)       |
| Interaction, layout or rendering           | [web](web/README.md)             | [browser journeys](../tests/04/ui.cjs) |
| Role instructions or plans                 | [agents](agents/README.md)       | [direction](direction/README.md)       |
| Retrieval or versioned changes             | [context](context/README.md)     | [scripts](scripts/README.md)           |
| Candidate comparisons or release decisions | [evolution](evolution/README.md) | [evaluation tests](../tests/10/)       |
| Timeline forks or script lineage           | [timelines](timelines/README.md) | [timeline tests](../tests/11/)         |

The service uses Node.js and SQLite. Desktop startup uses Playwright Chromium. The browser build bundles the Markdown lexer locally with esbuild. Application modules must remain independent of comparison labs and test fixtures.
