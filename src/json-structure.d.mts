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

export const API_JSON_LIMITS: JsonLimits;
export const BACKUP_JSON_LIMITS: JsonLimits;
type ErrorType = new (message: string) => Error;
export function keyBudget(limits: JsonLimits, errorType?: ErrorType): (key: string) => void;
export function scanJsonText(text: string, limits: JsonLimits, errorType?: ErrorType): void;
