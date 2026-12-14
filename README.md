# Codex Unleashed

Codex Unleashed is a fork of OpenAI’s Codex CLI for testing two ideas from Microsoft’s FreeHand research: give a capable model a shorter base prompt, and let it decide which tool output it still needs. Start with ordinary Codex, change one setting, and compare the same task on a fresh checkout. [FreeHand research](https://microsoft.github.io/FreeHand/) · [Upstream Codex](https://github.com/openai/codex)

## Try it on an Apple Silicon Mac

Download the macOS arm64 archive and its SHA-256 file from the prerelease into the same directory. The package includes the native CLI, its helpers, and ripgrep. The launcher requires Node 18 or later. [Download the macOS prerelease](https://github.com/uberto/codex-freehand/releases/tag/unleashed-2346e9c)

```sh
shasum -a 256 -c codex-unleashed-macos-arm64.sha256
mkdir -p "$HOME/.local/share/codex-unleashed" "$HOME/.local/bin"
tar -xzf codex-unleashed-macos-arm64.tar.gz -C "$HOME/.local/share/codex-unleashed"
ln -s "$HOME/.local/share/codex-unleashed/bin/codex-unleashed" "$HOME/.local/bin/codex-unleashed"
```

With `~/.local/bin` on PATH, open a project directory and run:

```sh
codex-unleashed --enable editable_history
```

This starts an interactive session with your native Codex authentication and tools. After a long test log, for example, the model can retain the failing assertion and drop the surrounding output from its next request. The original result stays in the saved rollout.

## Choose the experiment

| Command                                     | What the model gets                                                                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `codex-unleashed`                           | Native Codex with the two-sentence base prompt below. Use `codex-unleashed exec "task"` for a one-shot run.                         |
| `codex-unleashed --enable editable_history` | The same native session plus `edit_history`. The model can list prior tool results, shorten one, or clear its contents.             |
| `codex-unleashed freehand "task"`           | A separate one-shot harness with Bash, search, batched reads, patches, and an editable JSON history file. It uses `OPENAI_API_KEY`. |

The native base prompt is:

> You are a coding agent working in the user's workspace. Use the available tools to complete the user's request.

The four-tool harness has its own short runtime description. To inspect its settings without a model call, run `codex-unleashed freehand --print-config`. Individual runs can override settings, for example with `--set maxTurns=12` or `--set showMeterToModel=false`. [Configuration and examples](docs/unleashed-guide.md)

## What we have measured

In a captured first native request for `gpt-5.5`, the base instruction went from **21,299 to 111 characters**. The seven top-level tool schemas matched with history editing disabled. In a separate five-request regression with editing enabled, the model’s next request reflected a shortened tool result, then a cleared result. The on-disk rollout kept the original text.

Both checks used a local scripted provider. The live evaluation will compare correctness, re-reads, total tokens, and elapsed time on lookup, repair, and log-heavy debugging tasks. [Findings and evaluation plan](docs/unleashed-experiments.md)

## Build and reproduce

- [Build the named command from source](docs/unleashed-experiments.md#build-and-try-the-named-command)
- [Verify the macOS build and tests](docs/unleashed-macos-build.md)
- [Run paired experiments and tune the harness](docs/unleashed-guide.md#experiment-plan)
- [Upstream CLI documentation](https://developers.openai.com/codex) · [Apache-2.0 license](LICENSE)
