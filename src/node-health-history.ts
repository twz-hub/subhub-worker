export function markManualDisable(history: unknown): unknown[] {
  const next = Array.isArray(history) ? history.slice(-40) : [];
  const last = next.at(-1);
  if (last && typeof last === 'object' && !Array.isArray(last)) next[next.length - 1] = { ...last, manual_disabled: true };
  else next.push({ manual_disabled: true });
  return next;
}
