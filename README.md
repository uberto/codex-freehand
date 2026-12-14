# Codex Unleashed

This fork adds `codex freehand`, a one-shot coding harness for testing how much control to give a model over its own working context. The model receives the task, a minimal system prompt, and a configurable set of tools. It chooses what to run, how long to wait, and which previous results to keep. The launcher uses the native Codex workspace sandbox for each command and calls OpenAI Chat Completions for each model turn. The design follows Microsoft’s FreeHand approach. [FreeHand project](https://microsoft.github.io/FreeHand/)

## Try `codex-unleashed`

The macOS arm64 development build and SDK test results are recorded in the [build verification report](docs/unleashed-macos-build.md).

Run the packaged command from the project you want to work on. The default interactive session and `exec` use the native Codex toolset and the two-sentence base prompt. The `freehand` subcommand runs the editable-history experiment with Bash, search, read and patch. It uses `OPENAI_API_KEY` for live runs. The package includes the native runtime and ripgrep and requires Node 18+ on the host.

```sh
codex-unleashed
codex-unleashed exec "Find the test command and cite its source."
codex-unleashed freehand --print-config
codex-unleashed freehand "Find the test command and cite its source."
```

**Finding so far.** In a captured first request from native Codex 0.177.0 configured for `gpt-5.5`, the base instruction shrank from 21,299 to 111 characters. Both requests advertised the same seven top-level tools. In the separate FreeHand harness, pruning a command result removed it from the next request while the usage meter kept counting earlier turns. Live task accuracy, total billed tokens, cost and latency still need paired runs. [Measurements, reproduction and build instructions](docs/unleashed-experiments.md)

## Edit earlier tool results in native Codex

With a native binary built from this revision, run `codex-unleashed --enable editable_history` for interactive use or `codex-unleashed exec --enable editable_history "your task"`. This option adds `edit_history` to the model’s tools. Its description explains when a long result is worth shortening, how to list result IDs, and how to retain a finding or discard stale output. The model chooses the timing. [Design and FreeHand sources](docs/unleashed-experiments.md#how-freehand-teaches-history-editing)

## Test the minimal prompt in native Codex

To measure how much guidance the model needs, change just the native base instructions. This experiment runs the installed Codex CLI with its usual tools, authentication, sandbox and context management. Codex already supports replacing its model-specific instructions through `model_instructions_file`. The checked-in replacement reads:

> You are a coding agent working in the user's workspace. Use the available tools to complete the user's request.

From the fork checkout, set the path once. Then run either interactive Codex or a one-shot task in your chosen workspace. [Minimal prompt](experiments/freehand/native-minimal.md)

```sh
minimal_prompt="$(pwd)/experiments/freehand/native-minimal.md"
codex -c "model_instructions_file=\"$minimal_prompt\""
# Or run a single task
codex exec -c "model_instructions_file=\"$minimal_prompt\"" "Find the test command for this project."
```

For repeated runs, put `model_instructions_file = "/absolute/path/to/native-minimal.md"` in a named profile such as `~/.codex/minimal.config.toml`, then use `codex --profile minimal` or `codex exec --profile minimal`. Putting the same setting in `~/.codex/config.toml` selects the minimal prompt by default.

For a paired comparison, start fresh sessions at the same workspace revision, select the same model, and repeat the task with and without the override. Score the result independently and record input tokens, tool calls, and elapsed time. Tool schemas, repository instructions, and other runtime messages still contribute to the input. The native CLI manages its own history. The separate FreeHand experiment below adds model-editable history.

## Run the FreeHand experiment

Use macOS or Linux with Bash, Node 18 or newer, and a native Codex installation that supports `codex sandbox --include-managed-config -P :workspace`. Export `OPENAI_API_KEY` for live runs. The fork's Node launcher contains the experimental command. The installed Codex binary provides the sandbox.

```sh
git clone https://github.com/uberto/codex-freehand.git
export FREEHAND_REPO="$(cd codex-freehand && pwd)"
export CODEX_FREEHAND_BINARY="$(command -v codex)"

fh() { node "$FREEHAND_REPO/codex-cli/bin/codex.js" freehand "$@"; }
profile="$FREEHAND_REPO/experiments/freehand/small-toolset.json"

fh --config "$profile" --print-config
```

The four-tool profile uses ripgrep (`rg` on PATH) for text and filename searches. Change to the project you want the model to work in. This example runs with a 24-request cap, prints the answer to stdout, and writes one JSON meter record per completed turn to stderr. On failure, stderr also contains the error and the launcher exits nonzero.

```sh
fh --config "$profile" "Find this project's test command and cite the file that defines it."
```

## What happens during a turn

1. The launcher builds a request from the runtime description, the original task, the retained command history, and optionally the previous meter. The model can return a final answer or request one enabled tool.
2. Each tool runs in the sandbox with the project as its working directory. Bash starts a fresh shell. Filesystem changes persist across turns. Bash accepts a model-selected timeout in milliseconds. Other tools use the configured maximum. The launcher combines stdout and stderr, retains the first configured number of bytes, and records exit status, signal, and timeout.
3. In editable mode the runtime description gives the model a temporary JSON file containing prior calls. For example, after a verbose test run the model can shorten the output to the failing assertion. The launcher validates and reloads that file after the editing command, then appends the current call. The shortened assertion appears in the next request. An invalid edit restores the previous history and reports the error to the model. Append-only mode keeps the full sequence in memory.
4. The meter reports the last request’s prompt size, cumulative input, cached input and output tokens, elapsed seconds, and estimated USD when rates are supplied. Cached input is part of total input. Pruning can reduce the size of future requests. Tokens already billed stay in the totals.

## Configure a run

Start with the checked-in baseline and override individual settings on the command line. Settings resolve in increasing precedence from built-in defaults, environment variables, an explicitly selected JSON file, and then CLI options. Options precede the task. `--model` is shorthand for `--set model=...`. `--print-config` prints the resolved settings without calling the API. [Baseline profile](experiments/freehand/baseline.json)

| Setting               | Built-in default | Effect                                                                                                                                                                                           |
| --------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `model`               | `gpt-5.4`        | OpenAI model ID. Choose a Chat Completions model that supports developer messages and function calling. `OPENAI_MODEL` also sets it.                                                             |
| `tools`               | `["bash"]`       | Include Bash for commands and history editing. Optionally add `search`, `read` and `apply_patch` once each.                                                                                      |
| `historyMode`         | `editable`       | `editable` lets the model rewrite prior calls. `append-only` replays each completed call.                                                                                                        |
| `showMeterToModel`    | `true`           | Set to `false` to hide the meter from the model. Both settings emit the same metrics on stderr.                                                                                                  |
| `maxTurns`            | `null`           | Positive model-request limit, including the final answer. A tool call on the last turn still executes. Exhaustion exits nonzero.                                                                 |
| `maxCompletionTokens` | `null`           | Positive completion-token limit per request, including reasoning tokens on models that use them. `null` uses the API default.                                                                    |
| `maxCommandMs`        | `2147483647`     | Largest timeout a model can request, from 1 to 2147483647 ms. The baseline uses 120000 ms.                                                                                                       |
| `outputBytes`         | `65536`          | Combined stdout/stderr bytes retained per command, from 1 to 1048576.                                                                                                                            |
| `prices`              | `null`           | Three USD rates per million tokens in the order uncached input, cached input, output. Use prices for the selected model. `FREEHAND_USD_PER_MTOK` accepts the same three comma-separated numbers. |

For example, this prints a profile that retains all history, hides the meter from the model, and limits output to 8 KiB per command. Remove `--print-config` and supply a task to run it.

```sh
fh --config "$profile" --set historyMode=append-only \
  --set showMeterToModel=false --set outputBytes=8192 --print-config
```

## Compare the four-tool profile with Bash alone

| Tool          | When to use it                                                                                                                    | Sandboxed implementation                                    |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `search`      | Find paths by glob or matching lines by literal text or regular expression.                                                       | Launches ripgrep directly.                                  |
| `read`        | Read one or several files in one turn. Optional inclusive line bounds apply to each file. Output includes paths and line numbers. | Launches awk directly with the paths as separate arguments. |
| `apply_patch` | Add, update or delete files using the Codex patch format, including edits to the history file.                                    | Invokes the native Codex patch implementation directly.     |
| `bash`        | Run builds, tests, Git and other commands.                                                                                        | Starts Bash with a model-selected timeout.                  |

The system prompt describes the sandbox, the output limit and how to edit prior calls. Tool descriptions live in their schemas and contribute to input tokens. All four tools share the sandbox and output cap. [Four-tool profile](experiments/freehand/small-toolset.json)

To test the tool choice, compare the Bash-only and four-tool profiles on fresh checkouts with the same tasks. The profiles differ only in their tool lists. Compare task success, turns, input tokens and elapsed time. To measure the contribution of structured editing, repeat with three tools:

```sh
fh --config "$profile" --set 'tools=["bash","search","read"]' --print-config
```

## Experiment plan

**Question.** Does letting the model edit prior command output improve task completion or reduce tokens, cost, or elapsed time? Does seeing its own usage change that result? The four conditions below vary those two decisions independently.

| Condition          | History     | Meter visible to model |
| ------------------ | ----------- | ---------------------- |
| A (either profile) | Editable    | Yes                    |
| B                  | Append-only | Yes                    |
| C                  | Editable    | No                     |
| D                  | Append-only | No                     |

1. **Choose tasks and scoring before running.** Include a short repository lookup, a repair with an executable regression test, and a debugging task that produces long logs. Record the exact prompt, starting Git commit and test or expected answer for each. For the lookup, require both the correct command and its defining file.
2. **Run a paired comparison.** Run A through D on the same task and model from separate clean checkouts at the recorded commit. Keep the turn cap, output limit and pricing fixed. Rotate the order of the conditions across repetitions. Start with three repetitions per task and condition to see how noisy the measurements are.
3. **Capture each run.** Save the fork commit, native Codex version, resolved profile, stdout, stderr, exit status and independent test result outside the working checkout. Include capped, errored and incorrect runs in the counts. For a meter file ending in an error, use the last valid JSON meter record and label it as partial usage.
4. **Read the results.** Compare A with B and C with D to estimate the history effect. Compare A with C and B with D for the meter effect. Report passes out of attempts, median elapsed time and tokens, and total measured cost divided by successful tasks when pricing is available. Inspect individual failures before attributing a difference to the harness.
5. **Tune the next variable.** Repeat with a smaller `outputBytes` value on the log-heavy tasks. Test a different model in a separate batch. For an upstream comparison, run the same tasks with `codex exec`, record its model and permission settings, and score the outputs with the same tests. Its prompt, toolset and API path differ, so interpret that comparison as a whole-harness result.

For one run of condition B, with the shell function above and the current directory set to the task checkout:

```sh
out="$(mktemp -d)"
task="Find this project's test command and cite the file that defines it."
fh --config "$profile" --set historyMode=append-only --print-config > "$out/config.json"
git -C "$FREEHAND_REPO" rev-parse HEAD > "$out/harness-commit"
git rev-parse HEAD > "$out/task-commit"
"$CODEX_FREEHAND_BINARY" --version > "$out/codex-version"
printf '%s\n' "$task" > "$out/prompt"
status=0
fh --config "$profile" --set historyMode=append-only "$task" \
  > "$out/answer.txt" 2> "$out/meter.log" || status=$?
printf '%s\n' "$status" > "$out/exit-status"
```

## Verification and scope

From the fork root, run `CODEX_TEST_BINARY="$(command -v codex)" node --test codex-cli/tests/*.test.mjs`. The suite uses mock model replies for turn-by-turn assertions and the installed native sandbox for command execution. Live evaluation requires an API key and incurs API charges. This fork implements the experimental one-shot loop in the Node launcher. FreeHand's published benchmark results belong to the original project. [Implementation](codex-cli/bin/freehand.js) · [Tests](codex-cli/tests/freehand.test.mjs)

## Upstream Codex CLI

<p align="center"><strong>Codex CLI</strong> is a coding agent from OpenAI that runs locally on your computer.
<p align="center">
  <img src="https://github.com/openai/codex/blob/main/.github/codex-cli-splash.png" alt="Codex CLI splash" width="80%" />
</p>
</br>
If you want Codex in your code editor (VS Code, Cursor, Windsurf), <a href="https://developers.openai.com/codex/ide">install in your IDE.</a>
</br>If you want the desktop app experience, run <code>codex app</code> or visit <a href="https://chatgpt.com/codex?app-landing-page=true">the Codex App page</a>.
</br>If you are looking for the <em>cloud-based agent</em> from OpenAI, <strong>Codex Web</strong>, go to <a href="https://chatgpt.com/codex">chatgpt.com/codex</a>.</p>

---

## Quickstart

### Installing and running Codex CLI

Run the following on Mac or Linux to install Codex CLI:

```shell
curl -fsSL https://chatgpt.com/codex/install.sh | sh
```

Run the following on Windows to install Codex CLI:

```shell
powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"
```

The standalone installers download from `https://releases.openai.com/codex` by default and fall back to GitHub Releases if a metadata or asset download is unavailable. To force GitHub Releases, set `CODEX_INSTALLER_USE_RELEASES_OPENAI_COM` to `false` (`0` and `no` are also accepted):

```shell
curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_INSTALLER_USE_RELEASES_OPENAI_COM=false sh
```

```powershell
$env:CODEX_INSTALLER_USE_RELEASES_OPENAI_COM='false'; irm https://chatgpt.com/codex/install.ps1 | iex
```

Codex CLI can also be installed via the following package managers:

```shell
# Install using npm
npm install -g @openai/codex
```

```shell
# Install using Homebrew
brew install --cask codex
```

Then simply run `codex` to get started.

<details>
<summary>You can also go to the <a href="https://github.com/openai/codex/releases/latest">latest GitHub Release</a> and download the appropriate binary for your platform.</summary>

Each GitHub Release contains many executables, but in practice, you likely want one of these:

- macOS
  - Apple Silicon/arm64: `codex-aarch64-apple-darwin.tar.gz`
  - x86_64 (older Mac hardware): `codex-x86_64-apple-darwin.tar.gz`
- Linux
  - x86_64: `codex-x86_64-unknown-linux-musl.tar.gz`
  - arm64: `codex-aarch64-unknown-linux-musl.tar.gz`

Each archive contains a single entry with the platform baked into the name (e.g., `codex-x86_64-unknown-linux-musl`), so you likely want to rename it to `codex` after extracting it.

</details>

### Using Codex with your ChatGPT plan

Run `codex` and select **Sign in with ChatGPT**. We recommend signing into your ChatGPT account to use Codex as part of your Plus, Pro, Business, Edu, or Enterprise plan. [Learn more about what's included in your ChatGPT plan](https://help.openai.com/en/articles/11369540-codex-in-chatgpt).

You can also use Codex with an API key, but this requires [additional setup](https://developers.openai.com/codex/auth#sign-in-with-an-api-key).

## Docs

- [**Codex Documentation**](https://developers.openai.com/codex)
- [**Contributing**](./docs/contributing.md)
- [**Installing & building**](./docs/install.md)
- [**Open source fund**](./docs/open-source-fund.md)

This repository is licensed under the [Apache-2.0 License](LICENSE).
