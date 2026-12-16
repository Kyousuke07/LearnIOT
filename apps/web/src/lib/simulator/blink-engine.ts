export type PinLevel = 0 | 1;

export type SketchAction =
  | { type: "digitalWrite"; pin: number; level: PinLevel }
  | { type: "serial"; text: string }
  | { type: "delay"; ms: number };

export interface SketchAnalysis {
  syntaxValid: boolean;
  issues: string[];
  setupActions: SketchAction[];
  loopActions: SketchAction[];
  outputPin: number | null;
  bootMessage: string | null;
  hasHigh: boolean;
  hasLow: boolean;
  highDelayMs: number | null;
  lowDelayMs: number | null;
  loopDelayMs: number;
}

export interface TestResult {
  id: string;
  title: string;
  status: "passed" | "failed";
  detail: string;
  evidence: string;
  visibility: "public" | "hidden";
}

export interface EvaluationReport {
  status: "passed" | "failed";
  score: number;
  results: TestResult[];
  analysis: SketchAnalysis;
}

const normalizedPinAliases: Record<string, number> = {
  LED_BUILTIN: 2,
};

function stripComments(source: string): string {
  let result = "";
  let state: "normal" | "string" | "char" | "line" | "block" = "normal";
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const current = source[index];
    const next = source[index + 1];

    if (state === "normal") {
      if (current === "/" && next === "/") {
        state = "line";
        result += "  ";
        index += 1;
      } else if (current === "/" && next === "*") {
        state = "block";
        result += "  ";
        index += 1;
      } else {
        if (current === '"') state = "string";
        if (current === "'") state = "char";
        result += current;
      }
      continue;
    }

    if (state === "line") {
      if (current === "\n") {
        state = "normal";
        result += "\n";
      } else {
        result += " ";
      }
      continue;
    }

    if (state === "block") {
      if (current === "*" && next === "/") {
        state = "normal";
        result += "  ";
        index += 1;
      } else {
        result += current === "\n" ? "\n" : " ";
      }
      continue;
    }

    result += current;
    if (escaped) {
      escaped = false;
    } else if (current === "\\") {
      escaped = true;
    } else if (
      (state === "string" && current === '"') ||
      (state === "char" && current === "'")
    ) {
      state = "normal";
    }
  }

  return result;
}

function extractFunctionBody(
  source: string,
  functionName: "setup" | "loop",
): { body: string | null; unclosed: boolean } {
  const matcher = new RegExp(
    `\\b(?:void|int)\\s+${functionName}\\s*\\([^)]*\\)\\s*\\{`,
  );
  const match = matcher.exec(source);

  if (!match) return { body: null, unclosed: false };

  const openBrace = match.index + match[0].length - 1;
  let depth = 1;
  let inString: string | null = null;
  let escaped = false;

  for (let index = openBrace + 1; index < source.length; index += 1) {
    const current = source[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (current === "\\") {
        escaped = true;
      } else if (current === inString) {
        inString = null;
      }
      continue;
    }

    if (current === '"' || current === "'") {
      inString = current;
      continue;
    }

    if (current === "{") depth += 1;
    if (current === "}") depth -= 1;

    if (depth === 0) {
      return {
        body: source.slice(openBrace + 1, index),
        unclosed: false,
      };
    }
  }

  return { body: null, unclosed: true };
}

function collectConstants(source: string): Map<string, number> {
  const constants = new Map<string, number>();
  const definePattern = /#define\s+([A-Za-z_]\w*)\s+(\d+|LED_BUILTIN)\b/g;
  const constPattern =
    /\b(?:const|constexpr)\s+(?:int|uint8_t|byte)\s+([A-Za-z_]\w*)\s*=\s*(\d+|LED_BUILTIN)\s*;/g;

  for (const pattern of [definePattern, constPattern]) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) {
      const value = resolvePin(match[2], constants);
      if (value !== null) constants.set(match[1], value);
    }
  }

  return constants;
}

function resolvePin(
  token: string,
  constants: Map<string, number>,
): number | null {
  const normalized = token.trim();
  if (/^\d+$/.test(normalized)) return Number(normalized);
  if (normalized in normalizedPinAliases) return normalizedPinAliases[normalized];
  return constants.get(normalized) ?? null;
}

function decodeSerialText(value: string): string {
  return value
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

function parseActions(body: string, constants: Map<string, number>): SketchAction[] {
  const actions: SketchAction[] = [];
  const actionPattern =
    /digitalWrite\s*\(\s*([^,)]+?)\s*,\s*(HIGH|LOW|1|0|true|false)\s*\)\s*;|Serial\.println\s*\(\s*"((?:\\.|[^"\\])*)"\s*\)\s*;|delay\s*\(\s*(\d+)\s*\)\s*;/g;

  let match: RegExpExecArray | null;
  while ((match = actionPattern.exec(body)) !== null) {
    if (match[1] !== undefined && match[2] !== undefined) {
      const pin = resolvePin(match[1], constants);
      if (pin === null) continue;
      const level: PinLevel = /^(HIGH|1|true)$/.test(match[2]) ? 1 : 0;
      actions.push({ type: "digitalWrite", pin, level });
    } else if (match[3] !== undefined) {
      actions.push({ type: "serial", text: decodeSerialText(match[3]) });
    } else if (match[4] !== undefined) {
      actions.push({ type: "delay", ms: Number(match[4]) });
    }
  }

  return actions;
}

function findConfiguredOutputs(
  setupBody: string,
  constants: Map<string, number>,
): number[] {
  const pins: number[] = [];
  const pattern = /pinMode\s*\(\s*([^,)]+?)\s*,\s*OUTPUT\s*\)\s*;/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(setupBody)) !== null) {
    const pin = resolvePin(match[1], constants);
    if (pin !== null && !pins.includes(pin)) pins.push(pin);
  }

  return pins;
}

function findDelayAfterLevel(
  actions: SketchAction[],
  pin: number,
  level: PinLevel,
): number | null {
  const index = actions.findIndex(
    (action) =>
      action.type === "digitalWrite" &&
      action.pin === pin &&
      action.level === level,
  );

  if (index < 0) return null;

  for (let cursor = index + 1; cursor < actions.length; cursor += 1) {
    const action = actions[cursor];
    if (action.type === "delay") return action.ms;
    if (action.type === "digitalWrite") break;
  }

  return null;
}

export function analyzeSketch(source: string): SketchAnalysis {
  const cleaned = stripComments(source);
  const constants = collectConstants(cleaned);
  const setup = extractFunctionBody(cleaned, "setup");
  const loop = extractFunctionBody(cleaned, "loop");
  const issues: string[] = [];

  if (!setup.body) {
    issues.push(
      setup.unclosed ? "void setup() 缺少右花括号" : "缺少 void setup() 函数",
    );
  }
  if (!loop.body) {
    issues.push(
      loop.unclosed ? "void loop() 缺少右花括号" : "缺少 void loop() 函数",
    );
  }

  const setupBody = setup.body ?? "";
  const loopBody = loop.body ?? "";
  const setupActions = parseActions(setupBody, constants);
  const loopActions = parseActions(loopBody, constants);
  const configuredOutputs = findConfiguredOutputs(setupBody, constants);
  const writtenPins = loopActions
    .filter((action): action is Extract<SketchAction, { type: "digitalWrite" }> =>
      action.type === "digitalWrite",
    )
    .map((action) => action.pin);
  const outputPin =
    writtenPins.find((pin) => configuredOutputs.includes(pin)) ??
    configuredOutputs[0] ??
    null;

  if (setup.body && configuredOutputs.length === 0) {
    issues.push("尚未使用 pinMode(..., OUTPUT) 配置输出引脚");
  }
  if (
    outputPin !== null &&
    writtenPins.length > 0 &&
    !writtenPins.includes(outputPin)
  ) {
    issues.push(`GPIO ${outputPin} 已配置，但 loop() 中没有向它写入电平`);
  }

  const bootMessage =
    setupActions.find((action) => action.type === "serial")?.text ?? null;
  const hasHigh =
    outputPin !== null &&
    loopActions.some(
      (action) =>
        action.type === "digitalWrite" &&
        action.pin === outputPin &&
        action.level === 1,
    );
  const hasLow =
    outputPin !== null &&
    loopActions.some(
      (action) =>
        action.type === "digitalWrite" &&
        action.pin === outputPin &&
        action.level === 0,
    );
  const highDelayMs =
    outputPin === null ? null : findDelayAfterLevel(loopActions, outputPin, 1);
  const lowDelayMs =
    outputPin === null ? null : findDelayAfterLevel(loopActions, outputPin, 0);
  const loopDelayMs = loopActions
    .filter((action): action is Extract<SketchAction, { type: "delay" }> =>
      action.type === "delay",
    )
    .reduce((sum, action) => sum + action.ms, 0);

  return {
    syntaxValid: issues.length === 0,
    issues,
    setupActions,
    loopActions,
    outputPin,
    bootMessage,
    hasHigh,
    hasLow,
    highDelayMs,
    lowDelayMs,
    loopDelayMs,
  };
}

function makeResult(
  input: Omit<TestResult, "status">,
  passed: boolean,
): TestResult {
  return {
    ...input,
    status: passed ? "passed" : "failed",
  };
}

export function evaluateSketch(source: string): EvaluationReport {
  const analysis = analyzeSketch(source);
  const pinLabel = analysis.outputPin === null ? "输出引脚" : `GPIO ${analysis.outputPin}`;
  const buildPassed = analysis.syntaxValid;
  const bootPassed = /^BOOT\b/i.test(analysis.bootMessage ?? "");
  const outputPassed =
    analysis.outputPin !== null && analysis.hasHigh && analysis.hasLow;
  const rhythmPassed =
    analysis.highDelayMs !== null &&
    analysis.lowDelayMs !== null &&
    analysis.highDelayMs >= 100 &&
    analysis.lowDelayMs >= 100 &&
    analysis.highDelayMs <= 5000 &&
    analysis.lowDelayMs <= 5000;

  const results: TestResult[] = [
    makeResult(
      {
        id: "build",
        title: "程序结构正确并配置了 GPIO 输出模式",
        detail: buildPassed
          ? `${pinLabel} 已配置为 OUTPUT，setup() 与 loop() 结构完整。`
          : analysis.issues.join("；") || "程序结构不完整。",
        evidence: buildPassed
          ? `pinMode(${analysis.outputPin ?? "?"}, OUTPUT)`
          : "缺少构建所需的结构或 GPIO 配置",
        visibility: "public",
      },
      buildPassed,
    ),
    makeResult(
      {
        id: "boot-log",
        title: "启动后串口输出 BOOT 信息",
        detail: bootPassed
          ? `setup() 中输出了 "${analysis.bootMessage}"。`
          : analysis.bootMessage
            ? `实际启动日志是 "${analysis.bootMessage}"，需要以 BOOT 开头。`
            : "setup() 中还没有通过 Serial.println 输出启动信息。",
        evidence: analysis.bootMessage ?? "未发现串口启动日志",
        visibility: "public",
      },
      bootPassed,
    ),
    makeResult(
      {
        id: "gpio-output",
        title: `让 ${pinLabel} 同时输出高电平与低电平`,
        detail: outputPassed
          ? `loop() 中找到了 GPIO ${analysis.outputPin} 的 HIGH 与 LOW。`
          : "loop() 需要向同一个已配置引脚写入 HIGH 和 LOW。",
        evidence: `HIGH=${analysis.hasHigh ? "有" : "无"}，LOW=${analysis.hasLow ? "有" : "无"}`,
        visibility: "public",
      },
      outputPassed,
    ),
    makeResult(
      {
        id: "stable-rhythm",
        title: "LED 点亮和熄灭后都保持稳定时间",
        detail: rhythmPassed
          ? `高电平持续 ${analysis.highDelayMs}ms，低电平持续 ${analysis.lowDelayMs}ms。`
          : `检测到高电平等待 ${analysis.highDelayMs ?? "缺失"}，低电平等待 ${analysis.lowDelayMs ?? "缺失"}；两侧都应在 100–5000ms。`,
        evidence: `HIGH 后 delay=${analysis.highDelayMs ?? "未检测到"}；LOW 后 delay=${analysis.lowDelayMs ?? "未检测到"}`,
        visibility: "hidden",
      },
      rhythmPassed,
    ),
  ];

  const passedCount = results.filter((result) => result.status === "passed").length;
  const score = Math.round((passedCount / results.length) * 100);

  return {
    status: passedCount === results.length ? "passed" : "failed",
    score,
    results,
    analysis,
  };
}

