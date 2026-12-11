import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import { runBash, session } from "../bin/freehand.js";

import { defaults, resolveOptions } from "../bin/freehand-config.js";

const usage = {
  prompt_tokens: 20,
  completion_tokens: 10,
  prompt_tokens_details: { cached_tokens: 5 },
};
function reply(command) {
  const message = command
    ? {
        tool_calls: [
          {
            function: {
              name: "bash",
              arguments: JSON.stringify({ command, timeout_ms: 5000 }),
            },
          },
        ],
      }
    : { content: "done" };
  return {
    choices: [{ message, finish_reason: command ? "tool_calls" : "stop" }],
    usage,
  };
}

test("model edits are applied to the next request and the meter survives pruning", async () => {
  let file;
  let step = 0;
  const meters = [];
  const answer = await session({
    task: "inspect files",
    config: { ...defaults, prices: [1, 0.5, 2] },
    report: (line) => meters.push(JSON.parse(line)),
    complete: async (messages, tool) => {
      assert.equal(tool.function.name, "bash");
      file = JSON.parse(
        messages[0].content.match(/stored in (".*?") as a JSON/)[1],
      );
      assert.equal(messages[1].content, "inspect files");
      switch (++step) {
        case 1:
          return reply("first");
        case 2:
          assert.match(JSON.stringify(messages.slice(2)), /stale output/);
          return reply("prune");
        case 3:
          assert.doesNotMatch(JSON.stringify(messages), /stale output/);
          assert.equal(JSON.parse(messages.at(-1).content).input_tokens, 40);
          return reply("break history");
        default:
          assert.match(JSON.stringify(messages), /History edit rejected/);
          assert.match(JSON.stringify(messages), /pruned output/);
          return reply();
      }
    },
    execute: async (cmd) => {
      if (cmd === "first") return "stale output";
      if (cmd === "prune") {
        assert.equal(JSON.parse(await readFile(file)).length, 1);
        await writeFile(file, "[]");
        return "pruned output";
      }
      await writeFile(file, "{");
      return "broken";
    },
  });
  assert.equal(answer, "done");
  assert.equal(meters.at(-1).estimated_usd, 0.00015);
  await assert.rejects(readFile(file), { code: "ENOENT" });
});

test(
  "native sandbox returns output and enforces a model-selected timeout",
  { skip: !process.env.CODEX_TEST_BINARY },
  async () => {
    const binary = process.env.CODEX_TEST_BINARY;
    const result = JSON.parse(await runBash(binary, "printf hello", 5000));
    assert.equal(result.status, 0, result.output);
    assert.equal(result.output, "hello");
    const timeout = JSON.parse(await runBash(binary, "sleep 30", 500));
    assert.equal(timeout.timed_out, true);
  },
);

test("profile overrides environment and CLI overrides profile", async () => {
  const profile = new URL(
    "../../experiments/freehand/baseline.json",
    import.meta.url,
  );
  const { config, task } = await resolveOptions(
    ["--config", profile.pathname, "--set", "outputBytes=99", "--", "-lookup"],
    { OPENAI_MODEL: "other", FREEHAND_USD_PER_MTOK: "2,1,4" },
  );
  assert.equal(config.model, "gpt-5.4");
  assert.equal(config.maxTurns, 24);
  assert.equal(config.outputBytes, 99);
  assert.deepEqual(config.prices, [2, 1, 4]);
  assert.equal(task, "-lookup");
  for (const invalid of [
    "maxTurns=0",
    "historyMode=fixed",
    "showMeterToModel=no",
    "outputByte=42",
    "prices=[1,2]",
  ]) {
    await assert.rejects(
      resolveOptions(["--set", invalid], {}),
      /setting|value/,
    );
  }
});

test("append-only history, hidden meter, and a bounded turn budget", async () => {
  let requests = 0;
  const reports = [];
  await assert.rejects(
    session({
      task: "test",
      config: {
        ...defaults,
        historyMode: "append-only",
        showMeterToModel: false,
        maxTurns: 2,
        maxCommandMs: 5100,
      },
      report: (line) => reports.push(JSON.parse(line)),
      complete: async (messages, tool) => {
        requests++;
        assert.equal(
          tool.function.parameters.properties.timeout_ms.maximum,
          5100,
        );
        assert.doesNotMatch(messages[0].content, /stored in|meter/i);
        assert.ok(messages.every((m) => m.role !== "developer"));
        if (requests === 2) assert.equal(messages.at(-1).content, "retained");
        return reply("printf retained");
      },
      execute: async () => "retained",
    }),
    /Reached maxTurns \(2\)/,
  );
  assert.equal(requests, 2);
  assert.deepEqual(
    reports.map((r) => r.turn),
    [1, 2],
  );
});

test(
  "configured output limit truncates retained command output",
  { skip: !process.env.CODEX_TEST_BINARY },
  async () => {
    const result = JSON.parse(
      await runBash(process.env.CODEX_TEST_BINARY, "printf abcdef", 5000, 3),
    );
    assert.equal(result.output, "abc\n[output truncated at 3 bytes]");
  },
);
