// Parse the four arithmetic operators, decimal numbers and parentheses.
export function evaluateArithmetic(source) {
  if (source.length > 512) throw new Error('Use an expression of 512 characters or fewer');
  const tokens = source.trim().match(/(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[^\s]/gu) ?? [];
  let index = 0;

  function operand() {
    const token = tokens[index++];
    if (token === '+') return operand();
    if (token === '-' || token === '−') return -operand();
    if (token === '(') {
      const value = sum();
      if (tokens[index++] !== ')') throw new Error('Close the parenthesis');
      return value;
    }
    if (!token || !/^[\d.]/.test(token) || !Number.isFinite(Number(token))) {
      throw new Error('Enter a number or a parenthesized expression');
    }
    return Number(token);
  }

  function product() {
    let value = operand();
    while (['*', '×', '/', '÷'].includes(tokens[index])) {
      const operator = tokens[index++];
      const right = operand();
      if (operator === '*' || operator === '×') value *= right;
      else {
        if (right === 0) throw new Error('Cannot divide by zero');
        value /= right;
      }
    }
    return value;
  }

  function sum() {
    let value = product();
    while (['+', '-', '−'].includes(tokens[index])) {
      const operator = tokens[index++];
      const right = product();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  }

  const value = sum();
  if (index !== tokens.length) throw new Error('Check the operators and parentheses');
  if (!Number.isFinite(value)) throw new Error('Result is outside the supported range');
  return String(Number(value.toPrecision(15)));
}
