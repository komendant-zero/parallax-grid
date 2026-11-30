const FUNCTIONS = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  log: Math.log10,
  ln: Math.log,
  exp: Math.exp,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
};

const CONSTANTS = { pi: Math.PI, e: Math.E, tau: Math.PI * 2 };

function tokenize(input) {
  const tokens = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < input.length && /[0-9._]/.test(input[j])) j += 1;
      const raw = input.slice(i, j).replaceAll("_", "");
      if (!/^\d*\.?\d+$/.test(raw)) throw new Error(`Некорректное число: ${raw}`);
      tokens.push({ type: "number", value: Number(raw) });
      i = j;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      let j = i;
      while (j < input.length && /[a-zA-Z0-9_]/.test(input[j])) j += 1;
      tokens.push({ type: "ident", value: input.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }
    if ("+-*/%^(),".includes(ch)) {
      tokens.push({ type: ch });
      i += 1;
      continue;
    }
    if (ch === "*" && input[i + 1] === "*") {
      tokens.push({ type: "^" });
      i += 2;
      continue;
    }
    throw new Error(`Недопустимый символ: ${ch}`);
  }
  return tokens;
}

/** Safe arithmetic evaluator — no eval(), no globals. */
export function calculate(expression) {
  const input = String(expression || "").trim();
  if (!input) throw new Error("Пустое выражение");
  if (input.length > 240) throw new Error("Слишком длинное выражение");
  const tokens = tokenize(input);
  let pos = 0;
  const peek = () => tokens[pos];
  const take = (type) => {
    const token = tokens[pos];
    if (!token || token.type !== type) throw new Error(`Ожидался ${type}`);
    pos += 1;
    return token;
  };

  function parseExpression() {
    let left = parseTerm();
    while (peek()?.type === "+" || peek()?.type === "-") {
      const op = tokens[pos++].type;
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parseUnary();
    while (peek()?.type === "*" || peek()?.type === "/" || peek()?.type === "%") {
      const op = tokens[pos++].type;
      const right = parseUnary();
      if ((op === "/" || op === "%") && right === 0) throw new Error("Деление на ноль");
      left = op === "*" ? left * right : op === "/" ? left / right : left % right;
    }
    return left;
  }

  function parseUnary() {
    if (peek()?.type === "-") {
      pos += 1;
      return -parseUnary();
    }
    if (peek()?.type === "+") {
      pos += 1;
      return parseUnary();
    }
    return parsePower();
  }

  function parsePower() {
    const base = parsePrimary();
    if (peek()?.type === "^") {
      pos += 1;
      const exponent = parseUnary();
      if (Math.abs(exponent) > 1000) throw new Error("Слишком большая степень");
      return base ** exponent;
    }
    return base;
  }

  function parsePrimary() {
    const token = peek();
    if (!token) throw new Error("Неожиданный конец выражения");
    if (token.type === "number") {
      pos += 1;
      return token.value;
    }
    if (token.type === "(") {
      pos += 1;
      const value = parseExpression();
      take(")");
      return value;
    }
    if (token.type === "ident") {
      pos += 1;
      const name = token.value;
      if (FUNCTIONS[name]) {
        take("(");
        const args = [];
        if (peek()?.type !== ")") {
          args.push(parseExpression());
          while (peek()?.type === ",") {
            pos += 1;
            args.push(parseExpression());
          }
        }
        take(")");
        if (args.some((a) => !Number.isFinite(a))) throw new Error("Некорректный аргумент");
        return FUNCTIONS[name](...args);
      }
      if (CONSTANTS[name] !== undefined) return CONSTANTS[name];
      throw new Error(`Неизвестная функция: ${name}`);
    }
    throw new Error(`Неожиданный токен: ${token.type}`);
  }

  const result = parseExpression();
  if (pos !== tokens.length) throw new Error("Лишние символы в выражении");
  if (!Number.isFinite(result)) throw new Error("Результат не является конечным числом");
  return result;
}
