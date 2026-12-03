import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateArithmetic } from './src/arithmetic.js';

test('calculator supports precedence, grouping, unary signs, decimals and displayed operators', () => {
  for (const [input, expected] of [
    ['8÷2×(2+2)', '16'], ['7−3*2', '1'], ['-(4 + -2) / .5', '-4'], ['0.1+0.2', '0.3'],
    ['1e+21 / 2', '500000000000000000000'], ['0', '0'],
  ]) assert.equal(evaluateArithmetic(input), expected, input);
});

test('invalid expressions and division by zero report an error', () => {
  for (const input of ['', '1 / 0', '(2+3', '2 +', '1 2', '8..2', '2(3)', 'abc', '1e999', '1e308*1e308', '1'.repeat(513)]) {
    assert.throws(() => evaluateArithmetic(input), Error, input);
  }
});
