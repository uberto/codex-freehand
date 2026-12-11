import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import path from "node:path";
import { runTool, session } from "../bin/freehand.js";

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
    complete: async (messages, [tool]) => {
      assert.equal(tool.function.name, "bash");
      file = JSON.parse(
        messages[0].content.match(/prior calls in (".*?") \(JSON array/)[1],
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
    execute: async (_name, { command: cmd }) => {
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
    const result = JSON.parse(
      await runTool(binary, "bash", {
        command: "printf hello",
        timeout_ms: 5000,
      }),
    );
    assert.equal(result.status, 0, result.output);
    assert.equal(result.output, "hello");
    const timeout = JSON.parse(
      await runTool(binary, "bash", { command: "sleep 30", timeout_ms: 500 }),
    );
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
      complete: async (messages, [tool]) => {
        requests++;
        assert.equal(
          tool.function.parameters.properties.timeout_ms.maximum,
          5100,
        );
        assert.doesNotMatch(messages[0].content, /prior calls|meter/i);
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
      await runTool(
        process.env.CODEX_TEST_BINARY,
        "bash",
        { command: "printf abcdef", timeout_ms: 5000 },
        { ...defaults, outputBytes: 3 },
      ),
    );
    assert.equal(result.output, "abc\n[output truncated at 3 bytes]");
  },
);

test("disabled tools are rejected before execution", async () => {
  const response = reply("ignored");
  response.choices[0].message.tool_calls[0].function.name = "read";
  await assert.rejects(
    session({
      task: "test",
      complete: () => response,
      report: () => {},
      execute: () => assert.fail("disabled tool executed"),
    }),
    /Unexpected model response/,
  );
});

test(
  "structured calls run in the sandbox and replay as named tools in editable history",
  { skip: !process.env.CODEX_TEST_BINARY },
  async (t) => {
    const names = ["bash", "search", "read", "apply_patch"];
    const config = { ...defaults, tools: names, maxCommandMs: 5000 };
    const fixture = await mkdtemp(path.join(tmpdir(), "freehand tool test-"));
    t.after(() => rm(fixture, { recursive: true, force: true }));
    const first = path.join(fixture, "a $(echo x).txt");
    const second = path.join(fixture, "b.txt");
    await writeFile(first, "first line\nold [line]\nlast line\n");
    await writeFile(second, "another first line\nsecond line\n");
    const calls = [
      ["search", { mode: "files", path: fixture, query: "*.txt" }, /b\.txt/],
      [
        "search",
        { mode: "literal", path: fixture, query: "[line]" },
        /:2:old \[line\]/,
      ],
      [
        "search",
        { mode: "regex", path: fixture, query: "^another.*line$" },
        /b\.txt:1:another first line/,
      ],
      [
        "apply_patch",
        {
          patch: `*** Begin Patch\n*** Update File: ${first}\n@@\n-old [line]\n+edited line\n*** End Patch`,
        },
        /Success/,
      ],
      [
        "read",
        { paths: [first, second], start_line: 2, end_line: 2 },
        /:2:edited line\n[^\n]+b\.txt:2:second line\n$/,
      ],
    ];
    let step = 0;
    const answer = await session({
      task: "inspect profile",
      config,
      report: () => {},
      execute: (name, args) =>
        runTool(process.env.CODEX_TEST_BINARY, name, args, config),
      complete: async (messages, tools) => {
        assert.deepEqual(
          tools.map((tool) => tool.function.name),
          names,
        );
        if (step > 0) {
          const [name, args, expected] = calls[step - 1];
          const fn = messages.at(-3).tool_calls[0].function;
          assert.equal(fn.name, name);
          assert.deepEqual(JSON.parse(fn.arguments), args);
          const result = JSON.parse(messages.at(-2).content);
          assert.equal(result.status, 0, result.output);
          assert.match(result.output, expected);
        }
        if (step === calls.length) return reply();
        const [name, args] = calls[step++];
        const response = reply("ignored");
        response.choices[0].message.tool_calls[0].function = {
          name,
          arguments: JSON.stringify(args),
        };
        return response;
      },
    });
    assert.equal(answer, "done");
  },
);
