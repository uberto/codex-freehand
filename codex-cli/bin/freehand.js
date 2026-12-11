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

function bashTool(maxCommandMs) {
  return {
    type: "function",
    function: {
      name: "bash",
      description: "Run Bash in the current workspace.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          timeout_ms: { type: "integer", minimum: 1, maximum: maxCommandMs },
        },
        required: ["command", "timeout_ms"],
        additionalProperties: false,
      },
    },
  };
}

export function runBash(
  binary,
  command,
  timeout,
  outputBytes = defaults.outputBytes,
) {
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
        "/bin/bash",
        "--noprofile",
        "--norc",
        "-c",
        command,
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

async function loadHistory(file) {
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
          typeof entry?.command === "string" &&
          Number.isInteger(entry.timeout_ms) &&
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
  return entries.flatMap(({ command, timeout_ms, output, comment }, index) => {
    const id = `bash_${index}`;
    return [
      {
        role: "assistant",
        content: comment || null,
        tool_calls: [
          {
            id,
            type: "function",
            function: {
              name: "bash",
              arguments: JSON.stringify({ command, timeout_ms }),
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
  const historyDescription = editable
    ? `Completed calls are stored in ${JSON.stringify(file)} as a JSON array of {command, timeout_ms, comment, output}. You can edit, shorten or delete those entries using Bash. The file is reloaded after each command, then the just-completed call is appended.`
    : "Completed calls and their results stay in context.";
  const runtime = [
    `Bash runs in the current Codex workspace sandbox. Each call starts a fresh shell. Set timeout_ms for each command (maximum ${maxCommandMs}). Combined output is capped at ${outputBytes} bytes.`,
    historyDescription,
    "The task and runtime description stay in context.",
    showMeterToModel &&
      "A meter reports the previous request's input size, cumulative token usage, estimated cost when rates are provided, and elapsed time.",
    "Reply with text to finish.",
  ]
    .filter(Boolean)
    .join(" ");
  const bash = bashTool(maxCommandMs);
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
        bash,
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
          msg.tool_calls[0].function?.name !== "bash"
        )
          throw Error(`Unexpected model response (${choice.finish_reason})`);
        const { command, timeout_ms } = JSON.parse(
          msg.tool_calls[0].function.arguments,
        );
        if (
          typeof command !== "string" ||
          !Number.isInteger(timeout_ms) ||
          timeout_ms < 1 ||
          timeout_ms > maxCommandMs
        )
          throw Error("Invalid Bash command or timeout");
        let result = await execute(command, timeout_ms);
        if (editable) {
          try {
            entries = await loadHistory(file);
          } catch (error) {
            result += `\nHistory edit rejected: ${error.message}. Restored previous history.`;
          }
        }
        entries.push({
          command,
          timeout_ms,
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
    execute: (cmd, ms) => runBash(binary, cmd, ms, config.outputBytes),
    complete: async (messages, tool) => {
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
            tools: [tool],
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
