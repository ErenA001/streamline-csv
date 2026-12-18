import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compileSchema } from '../src/schema.js';

const schema = compileSchema({
  columns: {
    id: { type: 'int', required: true, min: 1 },
    score: { type: 'float', max: 10 },
    active: { type: 'bool' },
    born: { type: 'date' },
    kind: { type: 'enum', values: ['a', 'b'], default: 'a' },
    code: { type: 'string', pattern: '^[A-Z]{3}$' },
  },
});

describe('schema', () => {
  test('coerces valid values to their declared types and applies defaults', () => {
    const data = { id: '7', score: '2.5', active: 'yes', born: '2024-02-29', kind: '', code: 'ABC' };
    assert.deepEqual(schema.validate(data), []);
    assert.deepEqual(data, { id: 7, score: 2.5, active: true, born: '2024-02-29', kind: 'a', code: 'ABC' });
  });

  test('collects every error of a row instead of stopping at the first', () => {
    const data = { id: '0', score: 'abc', active: 'maybe', born: '2023-02-29', kind: 'z', code: 'abc' };
    const errors = schema.validate(data);
    assert.deepEqual(errors.map((e) => e.code), ['MIN', 'TYPE', 'TYPE', 'DATE_FORMAT', 'ENUM', 'PATTERN']);
    assert.deepEqual(errors.map((e) => e.column), ['id', 'score', 'active', 'born', 'kind', 'code']);
  });

  test('reports missing required values', () => {
    const errors = schema.validate({});
    assert.deepEqual(errors.map((e) => [e.column, e.code]), [['id', 'REQUIRED']]);
  });

  test('rejects invalid schema definitions', () => {
    assert.throws(() => compileSchema({}), { name: 'SchemaError' });
    assert.throws(() => compileSchema({ columns: { a: { type: 'xml' } } }), { name: 'SchemaError' });
    assert.throws(() => compileSchema({ columns: { a: { type: 'int', requird: true } } }), { name: 'SchemaError' });
    assert.throws(() => compileSchema({ columns: { a: { type: 'enum' } } }), { name: 'SchemaError' });
    assert.throws(() => compileSchema({ columns: { a: { type: 'int', min: 5, default: 1 } } }), { name: 'SchemaError' });
  });
});
