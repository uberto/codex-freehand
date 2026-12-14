# macOS arm64 build verification

## Native editable-history prerelease

The macOS arm64 archive contains native code from `2346e9c` and the four-tool JavaScript harness. The full locked Rust workspace built with Rust 1.99.1 and the `dev-small` profile, including the optional voice host. The standalone archive includes native Codex, its exec server and code-mode host, ripgrep, both experiment profiles, and the named launcher. The native binary reports the workspace version `0.0.0`. [Download the archive and checksum](https://github.com/uberto/codex-freehand/releases/tag/unleashed-2346e9c)

| Check against the packaged build | Result                                                                                                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native history editing           | The five-request regression passed. Listing, invalid-ID handling, replacement, clearing and retention of the original on disk were verified.                               |
| Native base prompt               | The first request shrank from 21,299 to 111 base-instruction characters. With editing disabled, the seven top-level schemas matched.                                       |
| Launcher integration             | All nine applicable tests passed. The Windows-only test was skipped on macOS.                                                                                              |
| Packaging                        | All 27 package-builder tests passed. The macOS archive passed SHA-256 verification.                                                                                        |
| SDK distributions                | Built the npm launcher and TypeScript SDK, passed type checking and all 50 TypeScript SDK tests, and built and integrity-checked the Python SDK and native runtime wheels. |

Archive SHA-256: `7d864dca52538eaf1cd63aa12e01b96618db03f60d96c0e584bb69d74265baff`. The test runs used a local scripted provider. [Reproduce the checks](unleashed-experiments.md) · [Run the planned live comparisons](unleashed-guide.md#experiment-plan)

## Earlier prompt-only build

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
