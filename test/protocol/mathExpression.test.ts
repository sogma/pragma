import { describe, expect, it } from "vitest";
import { evaluateMathExpression, type MathVariable } from "../../src/protocol/mathExpression.ts";

const values: Record<MathVariable, number> = { a: 6, b: 4, c: -2.5 };
const run = (source: string) => evaluateMathExpression(source, (name) => values[name]);

describe("evaluateMathExpression", () => {
  it("reads decimal numbers, a, b and c, and white space between them", () => {
    expect(run("2")).toBe(2);
    expect(run("0.5 + .25")).toBe(0.75);
    expect(run(" a\t+\nb ")).toBe(10);
    expect(run("c")).toBe(-2.5);
  });

  it("binds ^ tightest, then a sign, then * / %, then + -, grouping from the left", () => {
    expect(run("1 + 2 * 3")).toBe(7);
    expect(run("(1 + 2) * 3")).toBe(9);
    expect(run("10 - 4 - 3")).toBe(3);
    expect(run("12 / 3 / 2")).toBe(2);
    expect(run("2 * 3 ^ 2")).toBe(18);
    expect(run("a - -b")).toBe(10);
    expect(run("+a")).toBe(6);
  });

  it("groups a power from the right, binds it over a sign in front, and takes a signed exponent", () => {
    expect(run("2^3^2")).toBe(512);
    expect(run("-2^2")).toBe(-4);
    expect(run("(-2)^2")).toBe(4);
    expect(run("2^-1")).toBe(0.5);
  });

  it("gives a remainder the sign of the divisor", () => {
    expect(run("7 % 3")).toBe(1);
    expect(run("-7 % 3")).toBe(2);
    expect(run("7 % -3")).toBe(-2);
    expect(run("-6 % 3")).toBe(0);
    expect(run("5.5 % 2")).toBe(1.5);
  });

  it("rounds a half away from zero, either side of it", () => {
    expect(run("round(2.5)")).toBe(3);
    expect(run("round(-2.5)")).toBe(-3);
    expect(run("round(c)")).toBe(-3);
    expect(run("round(2.4)")).toBe(2);
    expect(Object.is(run("round(-0.4)"), 0)).toBe(true);
  });

  it("calls abs, sqrt, floor and ceil on one number, min and max on two or more", () => {
    expect(run("abs(c)")).toBe(2.5);
    expect(run("sqrt(16)")).toBe(4);
    expect(run("floor(c)")).toBe(-3);
    expect(run("ceil(c)")).toBe(-2);
    expect(run("min(a, b)")).toBe(4);
    expect(run("max(a, b, 10 - 1)")).toBe(9);
    expect(run("round(a * 100 / b)")).toBe(150);
  });

  it("asks only for the variables the expression names", () => {
    const asked: string[] = [];
    evaluateMathExpression("a * 2 + a", (name) => {
      asked.push(name);
      return 1;
    });
    expect(asked).toEqual(["a", "a"]);
  });

  it("fails on a blank expression and on text outside the grammar, saying where", () => {
    expect(() => run("")).toThrow("Write an expression, such as a + b");
    expect(() => run("   ")).toThrow("Write an expression");
    expect(() => run("a # b")).toThrow('"#" at character 3 isn\'t part of an expression');
    expect(() => run("2a")).toThrow('Expected an operator at character 2, before "a"');
    expect(() => run("a ** b")).toThrow('Expected a number at character 4, not "*"');
    expect(() => run("a +")).toThrow("The expression ends where a number should be");
    expect(() => run("(a + b")).toThrow('The "(" at character 1 is never closed');
    expect(() => run("a + b)")).toThrow('The ")" at character 6 closes nothing');
    expect(() => run("5.")).toThrow('"." at character 2 isn\'t part of an expression');
  });

  it("fails on a name that is no variable or function, and on a call that's wrong for its name", () => {
    expect(() => run("x + 1")).toThrow('"x" at character 1 is neither a, b, c nor one of the functions');
    expect(() => run("A")).toThrow('"A" at character 1 is neither a, b, c');
    expect(() => run("pi")).toThrow('"pi" at character 1 is neither');
    expect(() => run("a(2)")).toThrow('"a" at character 1 is a number, not a function');
    expect(() => run("abs")).toThrow('"abs" at character 1 takes its numbers in parentheses');
    expect(() => run("abs(a, b)")).toThrow("abs at character 1 takes one number, not 2");
    expect(() => run("min(a)")).toThrow("min at character 1 takes two or more numbers");
    expect(() => run("min(a b)")).toThrow('Expected "," or ")" at character 7');
  });

  it("fails on a step with no finite result, a division by zero included", () => {
    expect(() => run("a / 0")).toThrow('The "/" at character 3 divides by zero');
    expect(() => run("a % (b - 4)")).toThrow('The "%" at character 3 divides by zero');
    expect(() => run("min(1 / 0, 2)")).toThrow("divides by zero");
    expect(() => run("sqrt(c)")).toThrow("sqrt at character 1 gives no finite number");
    expect(() => run("10 ^ 400")).toThrow('The "^" at character 4 gives no finite number');
    expect(() => run("c ^ 0.5")).toThrow("gives no finite number");
    expect(() => run(`${"9".repeat(400)}`)).toThrow("The number at character 1 is too large");
  });
});
