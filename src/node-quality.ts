import '../static/node-quality.js';

export type NodeQualityGrade = 'excellent' | 'good' | 'fair' | 'poor' | 'unknown';

export interface NodeQualityInput {
  status?: unknown;
  latency_ms?: unknown;
  history?: unknown;
  fail_streak?: unknown;
  last_check?: unknown;
  [key: string]: unknown;
}

export interface NodeQualityResult {
  score: number | null;
  grade: NodeQualityGrade;
  label: string;
  reasons: string[];
  deductions: Array<{ code: string; points: number; reason: string }>;
  samples: number;
}

const engine = (globalThis as unknown as {
  SubHubNodeQuality: { scoreNodeQuality: (node: NodeQualityInput | null | undefined, now?: number) => NodeQualityResult };
}).SubHubNodeQuality;

export function scoreNodeQuality(node: NodeQualityInput | null | undefined, now?: number): NodeQualityResult {
  return engine.scoreNodeQuality(node, now);
}
