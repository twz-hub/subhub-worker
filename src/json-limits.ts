import { PublicError } from './util';

export interface JsonLimits {
  depth: number;
  containers: number;
  values: number;
  properties?: number;
  arrayItems?: number;
  propertyNames?: number;
  propertyNameLength?: number;
  rootKeys?: ReadonlySet<string>;
}

export const API_JSON_LIMITS: JsonLimits = {
  depth: 32, containers: 20_000, values: 100_000,
  properties: 512, arrayItems: 5000, propertyNames: 2048, propertyNameLength: 256,
};
const complexityError = () => new PublicError('请求 JSON 结构过于复杂，请减少嵌套或条目数量');
const fieldError = () => new PublicError('备份包含未知或重复的顶层字段');

function keyBudget(limits: JsonLimits) {
  const names = new Set<string>();
  return (key: string) => {
    if (key.length > (limits.propertyNameLength ?? 256)) throw complexityError();
    names.add(key);
    if (names.size > (limits.propertyNames ?? 2048)) throw complexityError();
  };
}

// This scan bounds allocation before JSON.parse; native JSON.parse still validates syntax.
export function assertJsonTextLimits(text: string, limits: JsonLimits): void {
  const stack: Array<{ type: number; members: number; key: boolean }> = [];
  const rootKeys = new Set<string>();
  const checkKey = keyBudget(limits);
  let containers = 0, values = 0;
  const countValue = () => {
    if (++values > limits.values) throw complexityError();
    const parent = stack.at(-1);
    if (parent?.type === 91 && ++parent.members > (limits.arrayItems ?? 5000)) throw complexityError();
  };
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    if (code === 34) {
      countValue();
      const start = index++;
      const parent = stack.at(-1);
      const property = parent?.type === 123 && parent.key;
      let escaped = false;
      for (; index < text.length; index++) {
        if (property && index - start > (limits.propertyNameLength ?? 256) * 6 + 2) throw complexityError();
        if (text.charCodeAt(index) === 92) { escaped = true; index++; continue; }
        if (text.charCodeAt(index) === 34) break;
      }
      if (property) {
        let key: unknown;
        try { key = escaped ? JSON.parse(text.slice(start, index + 1)) : text.slice(start + 1, index); }
        catch { throw new PublicError('请求 JSON 无效'); }
        if (stack.length === 1 && limits.rootKeys) {
          if (typeof key !== 'string' || !limits.rootKeys.has(key) || rootKeys.has(key)) throw fieldError();
          rootKeys.add(key);
        }
        if (typeof key !== 'string') throw new PublicError('请求 JSON 无效');
        checkKey(key);
        if (++parent.members > (limits.properties ?? 512)) throw complexityError();
        parent.key = false;
      }
    } else if (code === 123 || code === 91) {
      countValue();
      if (++containers > limits.containers || stack.length >= limits.depth) throw complexityError();
      stack.push({ type: code, members: 0, key: code === 123 });
    } else if (code === 125 || code === 93) {
      if (stack.pop()?.type !== (code === 125 ? 123 : 91)) throw new PublicError('请求 JSON 无效');
    } else if (code === 44) {
      const parent = stack.at(-1);
      if (parent?.type === 123) parent.key = true;
    } else if (code !== 58) {
      countValue();
      while (index + 1 < text.length && !/[\s,\[\]{}:"]/.test(text[index + 1])) index++;
    }
  }
}

// Direct restore callers must meet the same bounds before reserializing an existing graph.
export function assertJsonValueLimits(value: unknown, limits: JsonLimits): void {
  let containers = 0, values = 0;
  const checkKey = keyBudget(limits);
  function visit(current: unknown, depth: number): void {
    if (++values > limits.values) throw complexityError();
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
