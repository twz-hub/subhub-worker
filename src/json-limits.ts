import { keyBudget, scanJsonText, type JsonLimits } from './json-structure.mjs';
import { PublicError } from './util';

export { API_JSON_LIMITS, type JsonLimits } from './json-structure.mjs';
const complexityError = () => new PublicError('请求 JSON 结构过于复杂，请减少嵌套或条目数量');
const fieldError = () => new PublicError('备份包含未知或重复的顶层字段');

export function assertJsonTextLimits(text: string, limits: JsonLimits): void {
  scanJsonText(text, limits, PublicError);
}

export function assertJsonValueLimits(value: unknown, limits: JsonLimits): void {
  let containers = 0, values = 0;
  const checkKey = keyBudget(limits, PublicError);
  function visit(current: unknown, depth: number): void {
    if (++values > limits.values) throw complexityError();
    if (typeof current === 'number' && !Number.isFinite(current)) throw new PublicError('请求 JSON 数值无效');
    if (current === null || typeof current !== 'object') return;
    if (++containers > limits.containers || depth >= limits.depth) throw complexityError();
    if (Array.isArray(current)) {
      if (current.length > Math.min(limits.values - values, limits.arrayItems ?? 5000)) throw complexityError();
      for (const child of current) visit(child, depth + 1);
    } else {
      let members = 0;
      for (const key in current) {
        if (!Object.hasOwn(current, key)) continue;
        if (depth === 0 && limits.rootKeys && !limits.rootKeys.has(key)) throw fieldError();
        checkKey(key);
        if (++members > (limits.properties ?? 512)) throw complexityError();
        if (++values > limits.values) throw complexityError();
        visit((current as Record<string, unknown>)[key], depth + 1);
      }
    }
  }
  visit(value, 0);
}
