import { UsageError } from '../errors.js';
import { CaseStep } from './case.js';
import { DateStep } from './date.js';
import { DedupeStep } from './dedupe.js';
import { DropStep } from './drop.js';
import { RenameStep } from './rename.js';
import { TrimStep } from './trim.js';
import { ValidateStep } from './validate.js';

export { CaseStep, DateStep, DedupeStep, DropStep, RenameStep, TrimStep, ValidateStep };
export { RowStep } from './row-step.js';

/** Registry of step names. To add a step: write the class, then register it in `createStep`. */
export const STEP_NAMES = ['trim', 'case', 'date', 'validate', 'dedupe', 'rename', 'drop'];

/** @param {unknown} value array or comma separated string */
function toList(value) {
  if (value === undefined || value === null || value === false) return [];
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** @param {unknown} value object or "old:new,old2:new2" */
function toMap(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  const map = new Map();
  for (const pair of toList(value)) {
    const index = pair.indexOf(':');
    if (index <= 0 || index === pair.length - 1) throw new UsageError(`invalid rename mapping "${pair}" (expected old:new)`);
    map.set(pair.slice(0, index), pair.slice(index + 1));
  }
  return Object.fromEntries(map);
}

/** @param {unknown} value */
const toNumber = (value) => (value === undefined ? undefined : Number(value));

/**
 * Builds a step from a spec such as `{ step: "dedupe", keys: ["email"] }` (or just `"trim"`).
 * @param {string | Record<string, any>} spec
 * @param {{ schema?: import('../schema.js').CompiledSchema | null }} [context]
 */
export function createStep(spec, { schema = null } = {}) {
  const definition = typeof spec === 'string' ? { step: spec } : spec;
  if (definition === null || typeof definition !== 'object' || typeof definition.step !== 'string') {
    throw new UsageError('each step must be a name or an object like { "step": "trim" }');
  }
  const { step, ...options } = definition;
  switch (step) {
    case 'trim':
      return new TrimStep({ columns: toList(options.columns) });
    case 'case':
      return new CaseStep({
        lower: toList(options.lower),
        upper: toList(options.upper),
        title: toList(options.title),
        locale: options.locale,
      });
    case 'date': {
      const formats = toList(options.formats);
      return new DateStep({
        columns: toList(options.columns),
        formats: formats.length > 0 ? formats : undefined,
      });
    }
    case 'validate':
      if (!schema) throw new UsageError('validate step requires a schema (--schema file.json or "schema" in the config)');
      return new ValidateStep({ schema });
    case 'dedupe':
      return new DedupeStep({
        keys: toList(options.keys),
        exact: options.exact === true,
        expectedItems: toNumber(options.expectedItems),
        falsePositiveRate: toNumber(options.falsePositiveRate),
      });
    case 'rename':
      return new RenameStep({ map: toMap(options.map) });
    case 'drop':
      return new DropStep({ columns: toList(options.columns) });
    default:
      throw new UsageError(`unknown step "${step}" (available: ${STEP_NAMES.join(', ')})`);
  }
}
