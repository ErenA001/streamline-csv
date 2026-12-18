import { isIsoDate } from './dates.js';
import { SchemaError } from './errors.js';

const TYPES = ['string', 'int', 'float', 'bool', 'date', 'enum'];
const ALLOWED_KEYS = new Set(['type', 'required', 'min', 'max', 'pattern', 'default', 'values']);
const INT_RE = /^[+-]?\d+$/;
const FLOAT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const TRUE_WORDS = new Set(['true', '1', 'yes', 'y', 't']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'n', 'f']);

/** @param {unknown} value */
const isMissing = (value) => value === undefined || value === null || value === '';

/** @param {unknown} value */
function show(value) {
  const text = typeof value === 'string' ? JSON.stringify(value) : String(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

/**
 * Builds the per-type checker. A checker pushes errors and returns the coerced value.
 * @param {string} name
 * @param {string} type
 * @param {Record<string, any>} spec
 */
function buildChecker(name, type, spec) {
  const { min, max, pattern, values } = spec;
  const fail = (errors, code, message) => errors.push({ column: name, code, message });

  if (min !== undefined || max !== undefined) {
    for (const [label, bound] of [['min', min], ['max', max]]) {
      if (bound === undefined) continue;
      if (type === 'int' || type === 'float') {
        if (typeof bound !== 'number' || !Number.isFinite(bound)) throw new SchemaError(`column "${name}": ${label} must be a finite number`);
      } else if (type === 'string') {
        if (!Number.isInteger(bound) || bound < 0) throw new SchemaError(`column "${name}": ${label} must be a non-negative integer (string length)`);
      } else if (type === 'date') {
        if (typeof bound !== 'string' || !isIsoDate(bound)) throw new SchemaError(`column "${name}": ${label} must be a YYYY-MM-DD date`);
      } else {
        throw new SchemaError(`column "${name}": ${label} is not supported for type "${type}"`);
      }
    }
    if (min !== undefined && max !== undefined && min > max) throw new SchemaError(`column "${name}": min is greater than max`);
  }
  if (pattern !== undefined && type !== 'string') throw new SchemaError(`column "${name}": pattern is only supported for type "string"`);
  if (values !== undefined && type !== 'enum') throw new SchemaError(`column "${name}": values is only supported for type "enum"`);

  /** @returns {boolean} true when the value is out of range (error already pushed) */
  const outOfRange = (value, errors) => {
    if (min !== undefined && value < min) {
      fail(errors, 'MIN', `${show(value)} is below the minimum ${min}`);
      return true;
    }
    if (max !== undefined && value > max) {
      fail(errors, 'MAX', `${show(value)} is above the maximum ${max}`);
      return true;
    }
    return false;
  };

  switch (type) {
    case 'string': {
      let regex = null;
      if (pattern !== undefined) {
        if (typeof pattern !== 'string') throw new SchemaError(`column "${name}": pattern must be a string`);
        try {
          regex = new RegExp(pattern);
        } catch (err) {
          throw new SchemaError(`column "${name}": invalid pattern: ${err.message}`);
        }
      }
      return (value, errors) => {
        let text;
        if (typeof value === 'string') text = value;
        else if (typeof value === 'number' || typeof value === 'boolean') text = String(value);
        else {
          fail(errors, 'TYPE', `${show(value)} is not a string`);
          return undefined;
        }
        if (min !== undefined && text.length < min) {
          fail(errors, 'MIN', `length ${text.length} is below the minimum ${min}`);
          return undefined;
        }
        if (max !== undefined && text.length > max) {
          fail(errors, 'MAX', `length ${text.length} is above the maximum ${max}`);
          return undefined;
        }
        if (regex !== null && !regex.test(text)) {
          fail(errors, 'PATTERN', `${show(text)} does not match ${regex}`);
          return undefined;
        }
        return text;
      };
    }
    case 'int':
      return (value, errors) => {
        let n = Number.NaN;
        if (typeof value === 'number') n = value;
        else if (typeof value === 'string') {
          const trimmed = value.trim();
          if (INT_RE.test(trimmed)) n = Number(trimmed);
        }
        if (!Number.isSafeInteger(n)) {
          fail(errors, 'TYPE', `${show(value)} is not an integer`);
          return undefined;
        }
        return outOfRange(n, errors) ? undefined : n;
      };
    case 'float':
      return (value, errors) => {
        let n = Number.NaN;
        if (typeof value === 'number') n = value;
        else if (typeof value === 'string') {
          const trimmed = value.trim();
          if (FLOAT_RE.test(trimmed)) n = Number(trimmed);
        }
        if (!Number.isFinite(n)) {
          fail(errors, 'TYPE', `${show(value)} is not a number`);
          return undefined;
        }
        return outOfRange(n, errors) ? undefined : n;
      };
    case 'bool':
      return (value, errors) => {
        if (typeof value === 'boolean') return value;
        if (value === 0 || value === 1) return value === 1;
        if (typeof value === 'string') {
          const word = value.trim().toLowerCase();
          if (TRUE_WORDS.has(word)) return true;
          if (FALSE_WORDS.has(word)) return false;
        }
        fail(errors, 'TYPE', `${show(value)} is not a boolean`);
        return undefined;
      };
    case 'date':
      return (value, errors) => {
        const text = typeof value === 'string' ? value.trim() : null;
        if (text === null || !isIsoDate(text)) {
          fail(errors, 'DATE_FORMAT', `${show(value)} is not a valid YYYY-MM-DD date`);
          return undefined;
        }
        return outOfRange(text, errors) ? undefined : text;
      };
    case 'enum': {
      if (!Array.isArray(values) || values.length === 0 || values.some((v) => typeof v !== 'string')) {
        throw new SchemaError(`column "${name}": enum requires a non-empty "values" array of strings`);
      }
      const allowed = new Set(values);
      return (value, errors) => {
        const text = typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : null;
        if (text === null || !allowed.has(text)) {
          fail(errors, 'ENUM', `${show(value)} is not one of: ${values.join(', ')}`);
          return undefined;
        }
        return text;
      };
    }
    default:
      throw new SchemaError(`column "${name}": unknown type "${type}"`);
  }
}

/**
 * @param {string} name
 * @param {any} spec
 */
function compileColumn(name, spec) {
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new SchemaError(`column "${name}": definition must be an object`);
  }
  for (const key of Object.keys(spec)) {
    if (!ALLOWED_KEYS.has(key)) throw new SchemaError(`column "${name}": unknown property "${key}"`);
  }
  const type = spec.type ?? 'string';
  if (!TYPES.includes(type)) throw new SchemaError(`column "${name}": unknown type "${type}" (use ${TYPES.join(', ')})`);
  if (spec.required !== undefined && typeof spec.required !== 'boolean') {
    throw new SchemaError(`column "${name}": required must be true or false`);
  }
  const check = buildChecker(name, type, spec);
  const column = {
    name,
    required: spec.required === true,
    hasDefault: spec.default !== undefined,
    default: spec.default,
    check,
  };
  if (column.hasDefault) {
    const errors = [];
    const coerced = check(spec.default, errors);
    if (errors.length > 0) throw new SchemaError(`column "${name}": invalid default (${errors[0].message})`);
    column.default = coerced;
  }
  return column;
}

export class CompiledSchema {
  /** @param {ReturnType<typeof compileColumn>[]} columns */
  constructor(columns) {
    this.columns = columns;
  }

  /**
   * Validates one row, coercing values to their declared types in place.
   * Collects every problem instead of stopping at the first one (fail-soft).
   * @param {Record<string, any>} data
   * @returns {{ column: string, code: string, message: string }[]}
   */
  validate(data) {
    const errors = [];
    for (const column of this.columns) {
      const value = data[column.name];
      if (isMissing(value)) {
        if (column.hasDefault) data[column.name] = column.default;
        else if (column.required) errors.push({ column: column.name, code: 'REQUIRED', message: `"${column.name}" is required` });
        continue;
      }
      const before = errors.length;
      const coerced = column.check(value, errors);
      if (errors.length === before) data[column.name] = coerced;
    }
    return errors;
  }
}

/**
 * Compiles a declarative schema definition. Typos fail loudly (unknown properties are errors).
 * @param {{ columns: Record<string, object> }} definition
 */
export function compileSchema(definition) {
  if (
    definition === null ||
    typeof definition !== 'object' ||
    definition.columns === null ||
    typeof definition.columns !== 'object' ||
    Array.isArray(definition.columns)
  ) {
    throw new SchemaError('schema must be an object with a "columns" object');
  }
  const entries = Object.entries(definition.columns);
  if (entries.length === 0) throw new SchemaError('schema must define at least one column');
  return new CompiledSchema(entries.map(([name, spec]) => compileColumn(name, spec)));
}
