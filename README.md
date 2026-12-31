# Infra Spec Lint

Inspect Docker builds, Compose startup order and GitHub Actions job dependencies without leaving Mardo. Version 1.0.0 requires Mardo 1.2.8+.

```sh
mardo plugin install mardo.infra-spec-lint
```

For a local checkout, run `mardo plugin install ./infra-spec-lint` from its parent directory.

## Use in Mardo

Open a Dockerfile, a Compose, Kubernetes or Actions YAML file, or a Markdown runbook. Choose an **Infra** command.

| Command | Result |
| --- | --- |
| Inspect topology at cursor | Show a layered diagram and the first three findings. In Markdown, place the cursor inside a `dockerfile`, `yaml` or `yml` fence. Outside a fence, the first supported spec wins. |
| Jump to finding | Search findings across the whole buffer and jump to the original line. The picker lists up to 1,000 findings. |
| Copy topology as SVG | Copy the full diagram to paste into an SVG file. The preview scales large graphs to fit the modal. |

Choose **light** or **dark** in plugin settings. Violet marks the longest runnable paths. Each stage, service or job costs one step. Independent nodes in the same column can run in parallel. Blocked nodes stay out of the proposed order. The diagram distinguishes cycle members from downstream waits.

## What gets checked

- **Dockerfile** follows continuations, base-stage inheritance and named or numeric `COPY --from` references. It reports implicit or explicit latest tags, relative working directories, local `ADD`, root in the final stage and repeated `CMD` or `ENTRYPOINT` in one stage. Tag external copy images or use a registry path to distinguish them from misspelled stage names.
- **Compose** follows short and long `depends_on` forms, service namespace references and links. It checks networks, named volumes, cycles and intersecting published ports, including ranges, host addresses and protocols. Container-only ports have no fixed host binding.
- **Actions** checks `jobs`, scalar and list `needs`, missing jobs, cycles and effective workflow or job permissions. Remote actions and reusable workflows require a full 40-character commit SHA to pass the pinning check. Branches and tags such as `@main` and `@v4` can move. Local actions and Docker image references are exempt. The graph keeps one node per job. Static matrix counts account for `include` and `exclude`, with findings for empty matrices and counts above 256. Expressions, conditions and large rule combinations stay unevaluated.

The local YAML reader handles block and flow collections, quoted scalars, basic anchors and merges, and skips script bodies. Separate multiple YAML documents at the top level. This is a structural linter. It does not resolve external includes, interpolate the deployment environment or inspect image metadata. Port checks assume one host and report up to 4,096 collisions per Compose file.

## Kubernetes and deployment checks

Use a `k8s`, `kubernetes`, `yaml` or `yml` fence, or open a YAML manifest. Start a resource with a top-level `---` and optionally end it with `...`. Separators can include a trailing comment. Inspecting at the cursor shows the workload and its containers. **Jump to finding** searches the entire runbook, including `compose`, `docker-compose`, `workflow` and `github-actions` fences.

Workload checks cover Pods, common controllers, Jobs, CronJobs and Lists. Review old API versions, pod and container user settings, mutable image tags, CPU and memory requests and limits, readiness probes, host ports and plaintext environment secrets. Jobs and init containers skip the readiness check. The checker distinguishes secret references from literal environment values and omits the credential from its findings.

The **Check health checks, credentials and exposed ports** setting defaults on for Docker, Compose and Actions. It checks final-stage HEALTHCHECK inheritance, image versions, explicit root users, public host bindings, credential literals and broad Actions permissions. Turn it off to keep only the original topology and syntax checks for those three formats. Kubernetes checks run in either mode. Suggested fixes leave the source unchanged. For direct library calls, pass `{hardening:true}` as the third argument to enable the extra checks.

## Library and checks

`analyzeDocument(text, path)` in `lib/analyze.js` returns one report per recognized spec. Reports contain `nodes`, `edges`, `layers`, `order`, `criticalLayers`, `criticalPath`, `cycles`, `blocked` and one-based `diagnostics`. Pass a report to `renderSVG(report, "dark")` in `lib/svg.js`. All modules use local static imports.

Run `npm test` from this directory, or run `test/run.mjs`, `test/property.test.mjs` and `test/edge-cases.test.mjs` individually with Node or Apple `jsc`. The suites cover 600 seeded cases and benchmark analysis and SVG rendering for up to 200 jobs, 120 services and 100 stages.

The Node edge suite checks its SVGs with `xmllint --noout --nonet`. Run `node test/xml.mjs` for 120 additional SVGs. On macOS, `node test/xml.mjs --suites` also captures and validates every diagram from all three suites under both engines, including the actual JSC output. XML checks run outside the timed interval.

The only permission is `clipboard` for the explicit copy command. The plugin reads the live editor on demand, never runs builds or workflows, and makes no network requests.

### Replay the editor workflows

Run `npm test` for Node and `npm run test:jsc` for Apple JavaScriptCore on macOS. Both include `test/critic-torture.test.mjs`, which exercises large inputs, Markdown boundaries and stale editor actions and reports the slowest measured callback.

From this plugin directory run `node test/workflow-parity.test.mjs --check-jsc` on macOS. The test drives the host API in memory, then checks Node and Apple JavaScriptCore markup with `xmllint --noout --nonet`. Run the same file directly with Node or `jsc -m` for a single engine. Add `-- --emit-xml` to the JSC invocation to stream the XML for independent validation.

MIT © 2026 Floof Logic LLC.
