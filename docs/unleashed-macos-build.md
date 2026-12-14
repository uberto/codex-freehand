# macOS arm64 build verification

The experimental standalone package was assembled from fork revision `8fc7866`. Its native executables were compiled with the pinned Rust 1.99.1 toolchain using the development profile. The native CLI reports the workspace version `0.0.0`. Node 24.22.1 was used to test the launcher.

| Component          | Verification                                                                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standalone package | Built native Codex, the exec server and the code-mode host. The archive also contains ripgrep, the named launcher, the minimal prompt and both tool profiles. The installed launcher resolved its assets when started outside the checkout. |
| Native prompt      | Capturing the packaged CLI's first request locally reproduced 21,299 stock characters and 111 minimal characters. Both requests had the same seven top-level tools.                                                                         |
| JavaScript CLI     | Nine macOS-applicable tests passed with the packaged native sandbox. One Windows-only test was skipped. The first concurrent cold launch exceeded a five-second test timeout. The serial rerun passed.                                      |
| Package builder    | All 27 tests in the Python package-builder suite passed.                                                                                                                                                                                    |
| TypeScript SDK     | Built JavaScript and type declarations, passed type checking, produced an npm archive, and passed all 50 SDK tests against the source-built CLI.                                                                                            |
| Python SDK         | Built a source distribution, SDK wheel and macOS runtime wheel. The separately staged runtime wheel bundles Codex 0.177.0. Both staged wheels passed ZIP integrity checks.                                                                  |

The full locked Rust workspace also built on macOS arm64, including the optional voice host. Its GStreamer core and base libraries were built in a temporary prefix after a Homebrew dependency download failed. The standalone package uses the standard native CLI, exec server and code-mode host layout.

The local archive is `dist/codex-unleashed-macos-arm64.tar.gz`. Its SHA-256 is `4fba2948f3b66cddbaed57aabdc07bf84867e056a78fc0d68a905065b54809e0`. The launcher and SDK checks establish packaging and runtime behavior. Task quality, total billed tokens, cost and speed still require live paired runs. [Findings and reproduction instructions](unleashed-experiments.md)
