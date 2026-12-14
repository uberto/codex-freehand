import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { defaults, resolveOptions } from "./freehand-config.js";

const help = `Usage: codex freehand [--config FILE] [--model MODEL] [--set key=value]... "task"
       codex freehand [options] --print-config

Options precede the task. Use -- before a task starting with a dash.

Run a one-shot FreeHand-style session in the current workspace.
Requires macOS or Linux, Node 18+, and OPENAI_API_KEY.
OPENAI_MODEL sets the default model (gpt-5.4).
CODEX_FREEHAND_BINARY selects a native Codex binary for source checkouts.
FREEHAND_USD_PER_MTOK sets uncached input,cached input,output prices per million tokens.`;

function toolDefinition(name, maxCommandMs) {
  const text = { type: "string" };
  const line = { type: "integer", minimum: 1 };
  const definitions = {
    bash: [
      "Run a command in a fresh Bash shell.",
      {
        command: text,
        timeout_ms: { type: "integer", minimum: 1, maximum: maxCommandMs },
      },
      ["command", "timeout_ms"],
    ],
    search: [
      "Search with ripgrep. In files mode, query is a filename glob.",
      {
        mode: { enum: ["literal", "regex", "files"], type: "string" },
        query: text,
        path: text,
      },
      ["mode", "query", "path"],
    ],
    read: [
      "Read numbered lines from one or more files. Optional 1-based inclusive bounds apply to each file.",
      {
        paths: { type: "array", items: text, minItems: 1 },
        start_line: line,
        end_line: line,
      },
      ["paths"],
    ],
    apply_patch: [
      "Apply a Codex patch delimited by *** Begin Patch and *** End Patch. Use *** Add File:, *** Delete File:, or *** Update File: headers. For updates use @@ and context, -removed and +added lines.",
      { patch: text },
      ["patch"],
    ],
  };
  const [description, properties, required] = definitions[name];
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      },
    },
  };
}

function fileArgument(value) {
  if (typeof value !== "string" || !value) throw Error("Expected a path");
  return path.isAbsolute(value) ? value : "./" + value;
}

function commandFor(binary, name, args, maxCommandMs) {
  switch (name) {
    case "bash":
      if (
        typeof args?.command !== "string" ||
        !Number.isInteger(args.timeout_ms) ||
        args.timeout_ms < 1 ||
        args.timeout_ms > maxCommandMs
      )
        throw Error("Invalid Bash command or timeout");
      return ["/bin/bash", "--noprofile", "--norc", "-c", args.command];
    case "search": {
      if (
        typeof args?.query !== "string" ||
        !["files", "literal", "regex"].includes(args.mode)
      )
        throw Error("Expected a search mode and query");
      const flags =
        args.mode === "files"
          ? ["--files", "-g", args.query]
          : [
              "-n",
              "-H",
              ...(args.mode === "literal" ? ["-F"] : []),
              "-e",
              args.query,
            ];
      return ["rg", "--no-config", ...flags, "--", fileArgument(args.path)];
    }
    case "read": {
      if (!Array.isArray(args?.paths) || !args.paths.length)
        throw Error("Expected a nonempty paths array");
      const { start_line = 1, end_line = Number.MAX_SAFE_INTEGER } = args;
      if (
        !Number.isSafeInteger(start_line) ||
        !Number.isSafeInteger(end_line) ||
        start_line < 1 ||
        end_line < start_line
      )
        throw Error("Expected an inclusive positive line range");
      // awk opens the files inside the sandbox. Paths are separate arguments.
      return [
        "/usr/bin/awk",
        "-v",
        `lo=${start_line}`,
        "-v",
        `hi=${end_line}`,
        'FNR >= lo && FNR <= hi { print FILENAME ":" FNR ":" $0 } FNR == hi { nextfile }',
        ...args.paths.map(fileArgument),
      ];
    }
    case "apply_patch":
      if (typeof args?.patch !== "string" || !args.patch.length)
        throw Error("Expected a patch");
      return [binary, "--codex-run-as-apply-patch", args.patch];
    default:
      throw Error(`Unknown tool: ${name}`);
  }
}

export function runTool(binary, name, args, config = defaults) {
  const argv = commandFor(binary, name, args, config.maxCommandMs);
  const timeout = name === "bash" ? args.timeout_ms : config.maxCommandMs;
  const { outputBytes } = config;
  return new Promise((resolve, reject) => {
    const env = {};
    for (const key of ["HOME", "PATH", "TMPDIR", "LANG", "CODEX_HOME"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const child = spawn(
      binary,
      [
        "sandbox",
        "--include-managed-config",
        "-P",
        ":workspace",
        "--",
        ...argv,
      ],
      { env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    const killGroup = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    };
    const interrupt = () => {
      killGroup();
      process.exit(130);
    };
    const terminate = () => {
      killGroup();
      process.exit(143);
    };
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", terminate);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeout);
    const chunks = [];
    let bytes = 0;
    const collect = (chunk) => {
      const remaining = outputBytes - bytes;
      if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
      bytes += chunk.length;
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", reject);
    child.once("close", (status, signal) => {
      clearTimeout(timer);
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", terminate);
      killGroup();
      let output = Buffer.concat(chunks).toString("utf8");
      if (bytes > outputBytes)
        output += `\n[output truncated at ${outputBytes} bytes]`;
      resolve(JSON.stringify({ status, signal, timed_out: timedOut, output }));
    });
  });
}

async function loadHistory(file, allowedTools) {
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024)
      throw Error("Expected a regular history file under 16 MiB");
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(
        data,
        offset,
        data.length - offset,
        offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const entries = JSON.parse(data.toString("utf8", 0, offset));
    if (
      !Array.isArray(entries) ||
      !entries.every(
        (entry) =>
          allowedTools.includes(entry?.tool) &&
          entry.args &&
          typeof entry.args === "object" &&
          !Array.isArray(entry.args) &&
          typeof entry.output === "string" &&
          typeof entry.comment === "string",
      )
    )
      throw Error("Invalid history entries");
    return entries;
  } finally {
    await handle.close();
  }
}

async function saveHistory(file, entries) {
  const temp = path.join(path.dirname(file), randomUUID());
  await writeFile(temp, JSON.stringify(entries, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  await rename(temp, file);
}

function messagesFor(entries) {
  return entries.flatMap(({ tool, args, output, comment }, index) => {
    const id = `call_${index}`;
    return [
      {
        role: "assistant",
        content: comment || null,
        tool_calls: [
          {
            id,
            type: "function",
            function: {
              name: tool,
              arguments: JSON.stringify(args),
            },
          },
        ],
      },
      { role: "tool", tool_call_id: id, content: output },
    ];
  });
}

export async function session({
  task,
  complete,
  execute,
  config = defaults,
  report,
}) {
  // Keep the parent directory outside the model's control. Atomic renames
  // replace even a substituted symlink without following its target.
  const file = path.join(tmpdir(), `codex-freehand-${randomUUID()}.json`);
  const {
    historyMode,
    showMeterToModel,
    maxTurns,
    outputBytes,
    maxCommandMs,
    prices,
  } = config;
  const editable = historyMode === "editable";
  const runtime = [
    `Tools run in the workspace sandbox. Output limit: ${outputBytes} bytes per call.`,
    editable &&
      `Edit prior calls in ${JSON.stringify(file)} (JSON array). Edits apply after each call. Once you have extracted a finding from a long result, you can replace it with the facts and unresolved questions you still need.`,
  ]
    .filter(Boolean)
    .join(" ");
  const tools = config.tools.map((name) => toolDefinition(name, maxCommandMs));
  const start = performance.now();
  let entries = [];
  let input = 0,
    cached = 0,
    output = 0;
  let meter = "";
  try {
    if (editable) await saveHistory(file, entries);
    for (let turn = 1; maxTurns === null || turn <= maxTurns; turn++) {
      const response = await complete(
        [
          { role: "system", content: runtime },
          { role: "user", content: task },
          ...messagesFor(entries),
          ...(showMeterToModel && meter
            ? [{ role: "developer", content: meter }]
            : []),
        ],
        tools,
      );
      const choice = response.choices?.[0];
      const msg = choice?.message;
      if (!msg) throw Error("Model returned no message");
      const usage = response.usage;
      if (
        !Number.isFinite(usage?.prompt_tokens) ||
        !Number.isFinite(usage?.completion_tokens)
      )
        throw Error("Model returned no token usage");
      input += usage.prompt_tokens;
      cached += usage.prompt_tokens_details?.cached_tokens ?? 0;
      output += usage.completion_tokens;
      const cost = prices
        ? ((input - cached) * prices[0] +
            cached * prices[1] +
            output * prices[2]) /
          1e6
        : null;
      try {
        if (choice.finish_reason === "stop" && !msg.tool_calls?.length) {
          if (!msg.content && !msg.refusal)
            throw Error("Model returned an empty answer");
          return msg.content || msg.refusal;
        }
        if (
          choice.finish_reason !== "tool_calls" ||
          msg.tool_calls?.length !== 1 ||
          !config.tools.includes(msg.tool_calls[0].function?.name)
        )
          throw Error(`Unexpected model response (${choice.finish_reason})`);
        const call = msg.tool_calls[0].function;
        const args = JSON.parse(call.arguments);
        let result = await execute(call.name, args);
        if (editable) {
          try {
            entries = await loadHistory(file, config.tools);
          } catch (error) {
            result += `\nHistory edit rejected: ${error.message}. Restored previous history.`;
          }
        }
        entries.push({
          tool: call.name,
          args,
          comment: msg.content || "",
          output: result,
        });
        if (editable) await saveHistory(file, entries);
      } finally {
        meter = JSON.stringify({
          turn,
          last_context_tokens: usage.prompt_tokens,
          input_tokens: input,
          cached_input_tokens: cached,
          output_tokens: output,
          estimated_usd: cost,
          elapsed_seconds: Math.round((performance.now() - start) / 1000),
        });
        report(meter);
      }
    }
    throw Error(`Reached maxTurns (${maxTurns}) before a final answer`);
  } finally {
    if (editable) await rm(file, { force: true });
  }
}

export async function main(args, resolveBinary) {
  if (args.length === 1 && ["-h", "--help"].includes(args[0])) {
    console.log(help);
    return;
  }
  const { config, task, printConfig } = await resolveOptions(args);
  if (printConfig) {
    console.log(JSON.stringify(config, null, 2));
    return;
  }
  if (!task) throw Error(help);
  if (!["linux", "darwin"].includes(process.platform) || !globalThis.fetch)
    throw Error("Freehand requires macOS or Linux and Node 18+");
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw Error("Set OPENAI_API_KEY to run codex freehand");
  const binary = resolveBinary();
  const answer = await session({
    task,
    config,
    report: (meter) => console.error(meter),
    execute: (name, args) => runTool(binary, name, args, config),
    complete: async (messages, tools) => {
      const response = await fetch(
        "https://api.openai.com/v1/chat/completions",
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${key}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: config.model,
            ...(config.maxCompletionTokens === null
              ? {}
              : { max_completion_tokens: config.maxCompletionTokens }),
            messages,
            tools,
            parallel_tool_calls: false,
            store: false,
          }),
        },
      );
      if (!response.ok)
        throw Error(`OpenAI HTTP ${response.status}: ${await response.text()}`);
      return response.json();
    },
  });
  console.log(answer);
}
