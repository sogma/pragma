// A Math Expression node's arithmetic: a closed grammar read by hand, rules
// in docs/flow-nodes.md's "mathExpression" entry. Never handed to eval or
// new Function, and never to a library's evaluator: a Flow is a shared file,
// so its expression is text from someone else that a host runs.

export const MATH_VARIABLES = ["a", "b", "c"] as const;

export type MathVariable = (typeof MATH_VARIABLES)[number];

type Node =
  | { kind: "number"; value: number }
  | { kind: "variable"; name: MathVariable }
  | { kind: "negate"; operand: Node }
  | { kind: "binary"; operator: string; left: Node; right: Node; at: number }
  | { kind: "call"; name: string; args: Node[]; at: number };

const ONE_NUMBER: Record<string, (x: number) => number> = {
  abs: Math.abs,
  sqrt: Math.sqrt,
  floor: Math.floor,
  ceil: Math.ceil,
  // Half away from zero, the same either side of it: Math.round alone takes
  // -2.5 to -2.
  round: (x) => Math.sign(x) * Math.round(Math.abs(x)),
};

const MANY_NUMBERS: Record<string, (...xs: number[]) => number> = { min: Math.min, max: Math.max };

const FUNCTION_NAMES = [...Object.keys(ONE_NUMBER), ...Object.keys(MANY_NUMBERS)];

interface Token {
  text: string;
  at: number;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /\s+|(\d+(?:\.\d+)?|\.\d+|[a-z_]\w*|[-+*/%^(),])|(.)/giy;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    if (match[2] !== undefined) {
      throw new Error(`"${match[2]}" at character ${match.index + 1} isn't part of an expression`);
    }
    if (match[1] !== undefined) tokens.push({ text: match[1], at: match.index + 1 });
  }
  return tokens;
}

function parse(source: string): Node {
  const tokens = tokenize(source);
  if (tokens.length === 0) throw new Error("Write an expression, such as a + b");
  let index = 0;
  const peek = () => tokens[index]?.text;
  const where = () => (index < tokens.length ? `at character ${tokens[index].at}` : "at the end");

  function sum(): Node {
    let left = product();
    while (peek() === "+" || peek() === "-") {
      const { text, at } = tokens[index++];
      left = { kind: "binary", operator: text, left, right: product(), at };
    }
    return left;
  }

  function product(): Node {
    let left = signed();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const { text, at } = tokens[index++];
      left = { kind: "binary", operator: text, left, right: signed(), at };
    }
    return left;
  }

  // A sign binds looser than the power after it, so -2^2 is -4.
  function signed(): Node {
    if (peek() === "-") {
      index++;
      return { kind: "negate", operand: signed() };
    }
    if (peek() === "+") {
      index++;
      return signed();
    }
    return power();
  }

  // Grouped from the right, its exponent read as signed: 2^3^2 is 2^9.
  function power(): Node {
    const base = atom();
    if (peek() !== "^") return base;
    const at = tokens[index++].at;
    return { kind: "binary", operator: "^", left: base, right: signed(), at };
  }

  function atom(): Node {
    const token = tokens[index];
    if (!token) throw new Error("The expression ends where a number should be");
    if (token.text === "(") {
      index++;
      const inner = sum();
      if (peek() !== ")") throw new Error(`The "(" at character ${token.at} is never closed`);
      index++;
      return inner;
    }
    if (/^[\d.]/.test(token.text)) {
      index++;
      const value = Number(token.text);
      if (!Number.isFinite(value)) throw new Error(`The number at character ${token.at} is too large`);
      return { kind: "number", value };
    }
    if (/^[a-z_]/i.test(token.text)) {
      index++;
      const name = token.text;
      const called = peek() === "(";
      if ((MATH_VARIABLES as readonly string[]).includes(name)) {
        if (called) throw new Error(`"${name}" at character ${token.at} is a number, not a function`);
        return { kind: "variable", name: name as MathVariable };
      }
      if (!FUNCTION_NAMES.includes(name)) {
        throw new Error(
          `"${name}" at character ${token.at} is neither a, b, c nor one of the functions ${FUNCTION_NAMES.join(", ")}`,
        );
      }
      if (!called) throw new Error(`"${name}" at character ${token.at} takes its numbers in parentheses`);
      index++;
      const args = [sum()];
      while (peek() === ",") {
        index++;
        args.push(sum());
      }
      if (peek() !== ")") throw new Error(`Expected "," or ")" ${where()}`);
      index++;
      return { kind: "call", name, args, at: token.at };
    }
    throw new Error(`Expected a number ${where()}, not "${token.text}"`);
  }

  const tree = sum();
  if (index < tokens.length) {
    const stray = tokens[index];
    throw new Error(
      stray.text === ")"
        ? `The ")" at character ${stray.at} closes nothing`
        : `Expected an operator at character ${stray.at}, before "${stray.text}"`,
    );
  }
  return tree;
}

function finite(value: number, what: string): number {
  if (!Number.isFinite(value)) throw new Error(`${what} gives no finite number`);
  return value;
}

function evaluate(node: Node, variable: (name: MathVariable) => number): number {
  switch (node.kind) {
    case "number":
      return node.value;
    case "variable":
      return finite(variable(node.name), node.name);
    case "negate":
      return -evaluate(node.operand, variable);
    case "binary": {
      const x = evaluate(node.left, variable);
      const y = evaluate(node.right, variable);
      const what = `The "${node.operator}" at character ${node.at}`;
      if ((node.operator === "/" || node.operator === "%") && y === 0) throw new Error(`${what} divides by zero`);
      switch (node.operator) {
        case "+":
          return finite(x + y, what);
        case "-":
          return finite(x - y, what);
        case "*":
          return finite(x * y, what);
        case "/":
          return finite(x / y, what);
        case "^":
          return finite(x ** y, what);
        default: {
          // The sign of the divisor, so a counter wraps the same way below
          // zero: -7 % 3 is 2, where JavaScript's % gives -1.
          const rest = x % y;
          return finite(rest !== 0 && rest < 0 !== y < 0 ? rest + y : rest, what);
        }
      }
    }
    case "call": {
      const args = node.args.map((arg) => evaluate(arg, variable));
      const what = `${node.name} at character ${node.at}`;
      const one = ONE_NUMBER[node.name];
      if (one) {
        if (args.length !== 1) throw new Error(`${what} takes one number, not ${args.length}`);
        return finite(one(args[0]), what);
      }
      if (args.length < 2) throw new Error(`${what} takes two or more numbers`);
      return finite(MANY_NUMBERS[node.name](...args), what);
    }
  }
}

/** Works out `source`, asking `variable` for each of a, b and c it uses.
 * Throws, worded for the person fixing it, on an expression the grammar
 * refuses or a step with no finite result. */
export function evaluateMathExpression(source: string, variable: (name: MathVariable) => number): number {
  const value = evaluate(parse(source), variable);
  return value === 0 ? 0 : value;
}
