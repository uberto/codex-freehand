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

## How FreeHand teaches history editing

FreeHand’s Appendix B gives the model the transcript path, explains that the harness writes it after every turn, and invites it to remove, shorten or reorganize entries to reduce overhead and distraction. A per-turn meter supplies context size and cumulative usage. The authors explicitly leave the timing to the model. They observed edits in 0.2–2.2% of short AutomationBench tasks and 58.6–64.3% of Terminal-Bench Science tasks. Those rates describe the paper’s runs. [Paper, Appendix B and Table 9](https://arxiv.org/html/2612.02442) · [Published prompt](https://github.com/microsoft/FreeHand/blob/a5e3ebefb17393649549ff855551e4fd74bccadc/src/freehand/prompt.md)

The implementation hashes the provider-native transcript, adopts a valid changed prefix, and appends items generated since the last save. Malformed edits produce feedback. The runtime keeps a last-known-good transcript for recovery if the provider rejects an edit. [FreeHand runtime](https://github.com/microsoft/FreeHand/blob/a5e3ebefb17393649549ff855551e4fd74bccadc/src/freehand/runtime/agent.py#L1003-L1052)

In native Codex the opt-in `editable_history` feature exposes one structured editing tool in ordinary agent sessions. Its schema carries the guidance, so the two-sentence base prompt can stay fixed. For example, after diagnosing a test failure, the model can call `edit_history({})` to list completed result IDs, then send `{"call_id":"call_123","replacement":"parser_test.rs:42 expected 3 rows, got 2; empty records were skipped."}`. An empty replacement discards the body. Each accepted edit changes the model’s next sampling input while retaining its call/output pairing. The rollout and reviewer history keep the original result. The active window must still contain the target and its accepted edit for the projection to apply; normal native compaction and its accounting remain in effect. User and developer messages are outside the tool’s edit surface. This interface does not support FreeHand’s general reordering or insertion of image blocks.

A five-request scripted native run checked that the first request exposed the guidance, an unknown ID left history intact, a valid edit replaced one result, and a subsequent empty replacement cleared that result. The original body remained in the on-disk rollout. To repeat it, point `CODEX_TEST_BINARY` at the native CLI or named launcher built from this revision and run `python3 experiments/freehand/test_native_history.py`. This verifies dispatch and request construction; model judgment about when to edit still needs a live evaluation.

## Plan for evaluating native history edits

1. **Check request construction.** Run the five-request regression above against the candidate binary. Check both the next model request and the on-disk rollout. This check passed in the local macOS build.
2. **Run paired tasks.** Pick a short repository lookup, a repair with a failing test, and a debugging task with verbose logs. Record the starting commit, prompt, model and pass condition for each. Run the same native binary and minimal base prompt with `--enable editable_history` and `--disable editable_history` on fresh checkouts. Start with three repetitions per task and condition and alternate run order.
3. **Inspect how the model uses editing.** Record when it lists results, what it shortens, and whether it later has to retrieve discarded evidence. Measure pass rate, turns, input and cached tokens, and elapsed time for every attempt. Include the tool schema and editing calls in the cost of the enabled condition.
4. **Decide whether to change the guidance.** Review failed runs and cases where the feature stayed unused. If the model removed information it needed later, test a more specific retention instruction on the same tasks. If it rarely edited short runs, use the log-heavy runs to judge whether longer tasks benefit. Keep the feature opt-in until live results support a default.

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

These checks used scripted model replies. They establish that the controls affect the next request as intended. The open question is whether a live model uses them effectively. A shorter prompt could be offset by extra turns, and a useful history edit could save enough future input to justify the editing call. Run identical tasks in fresh checkouts, score them independently, and compare correctness, total tokens, elapsed time and cost per successful task. [Paired evaluation plan](unleashed-guide.md#experiment-plan)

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
