import { readFile } from "node:fs/promises";

export const toolNames = ["bash", "search", "read", "apply_patch"];

export const defaults = Object.freeze({
  model: "gpt-5.4",
  tools: ["bash"],
  historyMode: "editable",
  showMeterToModel: true,
  maxTurns: null,
  maxCompletionTokens: null,
  maxCommandMs: 2147483647,
  outputBytes: 65536,
  prices: null,
});

function validate(key, value) {
  switch (key) {
    case "model":
      return typeof value === "string" && value.trim().length > 0;
    case "tools":
      return (
        Array.isArray(value) &&
        value.includes("bash") &&
        value.every((name) => toolNames.includes(name)) &&
        new Set(value).size === value.length
      );
    case "historyMode":
      return ["editable", "append-only"].includes(value);
    case "showMeterToModel":
      return typeof value === "boolean";
    case "maxTurns":
    case "maxCompletionTokens":
      return value === null || (Number.isSafeInteger(value) && value > 0);
    case "maxCommandMs":
      return Number.isInteger(value) && value >= 1 && value <= 2147483647;
    case "outputBytes":
      return Number.isInteger(value) && value >= 1 && value <= 1048576;
    case "prices":
      return (
        value === null ||
        (Array.isArray(value) &&
          value.length === 3 &&
          value.every((rate) => Number.isFinite(rate) && rate >= 0))
      );
    default:
      return false;
  }
}

export async function resolveOptions(args, env = process.env) {
  const overrides = Object.create(null);
  let configFile,
    printConfig = false;
  let i = 0;
  for (; i < args.length && args[i].startsWith("-"); i++) {
    const flag = args[i];
    if (flag === "--") {
      i++;
      break;
    }
    if (flag === "--print-config") {
      printConfig = true;
      continue;
    }
    if (!["--config", "--model", "--set"].includes(flag))
      throw Error(`Unknown option ${flag}`);
    const value = args[++i];
    if (!value || value.startsWith("--"))
      throw Error(`Missing value for ${flag}`);
    if (flag === "--config") configFile = value;
    if (flag === "--model") overrides.model = value;
    if (flag === "--set") {
      const pos = value.indexOf("=");
      if (pos < 1) throw Error("--set expects key=value");
      const raw = value.slice(pos + 1);
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = raw;
      }
      overrides[value.slice(0, pos)] = parsed;
    }
  }
  let profile = {};
  if (configFile) {
    try {
      profile = JSON.parse(await readFile(configFile, "utf8"));
    } catch (error) {
      throw Error(`Cannot load ${configFile}: ${error.message}`);
    }
    if (!profile || typeof profile !== "object" || Array.isArray(profile))
      throw Error("The profile must be a JSON object");
  }
  const environment = {};
  if (env.OPENAI_MODEL) environment.model = env.OPENAI_MODEL;
  if (env.FREEHAND_USD_PER_MTOK !== undefined)
    environment.prices = env.FREEHAND_USD_PER_MTOK.split(",").map((r) =>
      r.trim() ? Number(r) : NaN,
    );
  const config = { ...defaults, ...environment, ...profile, ...overrides };
  for (const [key, value] of Object.entries(config)) {
    if (!Object.hasOwn(defaults, key)) throw Error(`Unknown setting: ${key}`);
    if (!validate(key, value))
      throw Error(`Invalid value for ${key}: ${JSON.stringify(value)}`);
  }
  return { config, printConfig, task: args.slice(i).join(" ").trim() };
}
