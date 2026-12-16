import { describe, expect, it } from "vitest";

import { analyzeSketch, evaluateSketch } from "./blink-engine";

const starterSketch = `
const int LED_PIN = 2;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  Serial.println("BOOT blinkey ready");
}

void loop() {
  digitalWrite(LED_PIN, HIGH);
  Serial.println("LED ON");
  // TODO: 在这里等待 500ms
  digitalWrite(LED_PIN, LOW);
  Serial.println("LED OFF");
  delay(500);
}
`;

describe("blink engine", () => {
  it("fails the rhythm test for the intentional starter gap", () => {
    const report = evaluateSketch(starterSketch);

    expect(report.status).toBe("failed");
    expect(report.results.find((result) => result.id === "build")?.status).toBe(
      "passed",
    );
    expect(
      report.results.find((result) => result.id === "stable-rhythm")?.status,
    ).toBe("failed");
  });

  it("accepts the authored reference implementation", () => {
    const report = evaluateSketch(
      starterSketch.replace("// TODO: 在这里等待 500ms", "delay(500);"),
    );

    expect(report.status).toBe("passed");
    expect(report.score).toBe(100);
  });

  it("accepts macro, boolean and built-in LED equivalents", () => {
    const report = evaluateSketch(`
      #define STATUS_LED LED_BUILTIN

      void setup() {
        Serial.begin(115200);
        pinMode(STATUS_LED, OUTPUT);
        Serial.println("BOOT equivalent");
      }

      void loop() {
        digitalWrite(STATUS_LED, true);
        delay(250);
        digitalWrite(STATUS_LED, false);
        delay(250);
      }
    `);

    expect(report.status).toBe("passed");
    expect(report.analysis.outputPin).toBe(2);
    expect(report.analysis.highDelayMs).toBe(250);
  });

  it("accepts numeric pin values and numeric levels", () => {
    const report = evaluateSketch(`
      void setup() {
        Serial.begin(115200);
        pinMode(2, OUTPUT);
        Serial.println("BOOT numeric");
      }

      void loop() {
        digitalWrite(2, 1);
        delay(150);
        digitalWrite(2, 0);
        delay(150);
      }
    `);

    expect(report.status).toBe("passed");
  });

  it("reports a concrete build issue when pinMode is missing", () => {
    const analysis = analyzeSketch(`
      void setup() {
        Serial.println("BOOT");
      }
      void loop() {
        digitalWrite(2, HIGH);
        delay(500);
      }
    `);

    expect(analysis.syntaxValid).toBe(false);
    expect(analysis.issues).toContain(
      "尚未使用 pinMode(..., OUTPUT) 配置输出引脚",
    );
  });
});

