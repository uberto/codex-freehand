# Codex Unleashed experiment findings

## Native prompt comparison

The hypothesis is that a capable model can carry out coding tasks with less standing guidance. To isolate that question, the named launcher supplies a custom base-instructions file to native Codex. The task, native tool interface, permissions, authentication and context management then follow the normal Codex path. [Prompt file](../experiments/freehand/native-minimal.md)

On macOS arm64, two fresh native Codex 0.177.0 processes sent their first request to a loopback mock Responses endpoint. Both used the model identifier `gpt-5.5`, a temporary configuration directory and the same task. The mock returned a fixed answer and made no model calls. The test compared the outgoing tool schemas and inspected the corresponding developer message. The top-level `instructions` field was empty in these captures.

| First request                        | Base instruction characters | Top-level tools |
| ------------------------------------ | --------------------------: | --------------: |
| Stock native Codex                   |                      21,299 |               7 |
| Native Codex with the minimal prompt |                         111 |               7 |

The reduction was 21,188 characters, or 99.48% of that one message. Other developer messages, task text and tool schemas also occupy context. Measuring total billed tokens requires API usage from a live provider. Tool count can vary with the model, configuration and CLI revision.

To repeat the capture against a built package, run from the fork checkout:

```sh
pkg="$PWD/dist/codex-unleashed"
python3 experiments/freehand/compare_native_prompts.py \
  --codex "$pkg/bin/codex" --unleashed "$pkg/bin/codex-unleashed"
```

The same script works with an installed stock CLI and the local prompt file when invoked without arguments. [Capture script](../experiments/freehand/compare_native_prompts.py)

## Editable history and the four tools

The FreeHand subcommand calls Chat Completions in a one-shot loop. Bash, search, read and apply_patch share a workspace sandbox. Search invokes ripgrep directly, read batches numbered line ranges across files, and apply_patch invokes the native patch implementation. A model can use Bash or a patch to shorten the JSON history file between requests. Its original task and the runtime description stay in context. [Four-tool profile](../experiments/freehand/small-toolset.json)

The macOS tests and scripted turns exercised the following behaviors:

| Check                                      | Observation                                                                                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Prune an earlier tool result               | The next request omitted the removed result. Its tokens still counted toward the meter.                                                                                        |
| Write invalid history JSON                 | The harness restored the previous valid entries and returned the error to the model.                                                                                           |
| Use append-only history and hide the meter | Prior tool results stayed visible. Stderr continued to receive turn and usage records.                                                                                         |
| Search, patch and read files               | The sandbox performed literal, regex and path searches, patched a file, then returned line ranges from two files. The next request replayed each tool under its original name. |
| Limit runtime or output                    | Bash terminated at its selected timeout. Oversized combined command output was truncated at the configured byte limit.                                                         |
| Reach the turn cap                         | The harness exited with an error after the allowed number of requests.                                                                                                         |

These checks used scripted model replies. They establish that the controls affect the next request as intended. The open question is whether a live model uses them effectively. A shorter prompt could be offset by extra turns, and a useful history edit could save enough future input to justify the editing call. Run identical tasks in fresh checkouts, score them independently, and compare correctness, total tokens, elapsed time and cost per successful task. [Paired evaluation plan](../README.md#experiment-plan)

## Build and try the named command

Run the following from the checkout on macOS or Linux with the repository's Rust toolchain, platform build dependencies, Python 3.11+ and Node 18+. The existing package builder assembles native Codex, its helper binaries and ripgrep. The `--unleashed` option adds the named command, prompt, profiles and JavaScript harness.

```sh
export CODEX_REPO_ROOT="$PWD"
python3 scripts/build_codex_package.py --unleashed \
  --package-dir "$PWD/dist/codex-unleashed" \
  --archive-output "$PWD/dist/codex-unleashed.tar.gz"
"$PWD/dist/codex-unleashed/bin/codex-unleashed" freehand --print-config
```

For a command on PATH, link the named launcher from the assembled package to a bin directory. Keep the package directory together so the launcher can locate its native runtime and profiles.

```sh
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/dist/codex-unleashed/bin/codex-unleashed" "$HOME/.local/bin/codex-unleashed"
```

Run the launcher suite against the packaged native runtime:

```sh
CODEX_TEST_BINARY="$PWD/dist/codex-unleashed/bin/codex" node --test codex-cli/tests/*.test.mjs
```
