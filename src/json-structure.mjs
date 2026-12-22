export const API_JSON_LIMITS = {
  depth: 32, containers: 20_000, values: 100_000,
  properties: 512, arrayItems: 5000, propertyNames: 2048, propertyNameLength: 256,
};
export const BACKUP_JSON_LIMITS = {
  ...API_JSON_LIMITS, containers: 250_000, values: 2_500_000,
  rootKeys: new Set(['version', 'exported', 'exported_at', 'nodes', 'tokens', 'subs', 'settings', 'metadata']),
};
export function keyBudget(limits, ErrorType = Error) {
  const names = new Set();
  return key => {
    if (key.length > (limits.propertyNameLength ?? 256)) throw new ErrorType('请求 JSON 结构过于复杂，请减少嵌套或条目数量');
    names.add(key);
    if (names.size > (limits.propertyNames ?? 2048)) throw new ErrorType('请求 JSON 结构过于复杂，请减少嵌套或条目数量');
  };
}

// This scan bounds allocation before JSON.parse; native JSON.parse still validates syntax.
export function scanJsonText(text, limits, ErrorType = Error) {
  const complexityError = () => new ErrorType('请求 JSON 结构过于复杂，请减少嵌套或条目数量');
  const fieldError = () => new ErrorType('备份包含未知或重复的顶层字段');
  const stack = [];
  const checkKey = keyBudget(limits, ErrorType);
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
        let key;
        try { key = escaped ? JSON.parse(text.slice(start, index + 1)) : text.slice(start + 1, index); }
        catch { throw new ErrorType('请求 JSON 无效'); }
        if (typeof key !== 'string') throw new ErrorType('请求 JSON 无效');
        if (stack.length === 1 && limits.rootKeys && (!limits.rootKeys.has(key) || parent.keys.has(key))) throw fieldError();
        if (parent.keys.has(key)) throw new ErrorType('请求 JSON 包含重复字段');
        parent.keys.add(key);
        checkKey(key);
        if (++parent.members > (limits.properties ?? 512)) throw complexityError();
        parent.key = false;
      }
    } else if (code === 123 || code === 91) {
      countValue();
      if (++containers > limits.containers || stack.length >= limits.depth) throw complexityError();
      stack.push({ type: code, members: 0, key: code === 123, keys: code === 123 ? new Set() : null });
    } else if (code === 125 || code === 93) {
      if (stack.pop()?.type !== (code === 125 ? 123 : 91)) throw new ErrorType('请求 JSON 无效');
    } else if (code === 44) {
      const parent = stack.at(-1);
      if (parent?.type === 123) parent.key = true;
    } else if (code !== 58) {
      countValue();
      const start = index;
      while (index + 1 < text.length && !/[\s,\[\]{}:"]/.test(text[index + 1])) index++;
      if ((code === 45 || code >= 48 && code <= 57) && !Number.isFinite(Number(text.slice(start, index + 1)))) {
        throw new ErrorType('请求 JSON 数值无效');
      }
    }
  }
}
