import type { ParsedNode } from './types';
import { PublicError } from './util';

export const MAX_IMPORT_LINES = 200_000;
export const MAX_IMPORT_LINE_LENGTH = 256 * 1024;
const MAX_BASE64_ENVELOPE_LENGTH = 8 * 1024 * 1024;

export function invalidImportDocument(raw: string) {
  if (/^\s*<(?:!doctype\s+html\b|\/?(?:html|head|body|title|meta|script|style|div|pre|p|a|form|table)\b)/im.test(raw)) {
    return { nodes: [] as ParsedNode[], errors: ['内容为 HTML 页面，请粘贴订阅正文'], kind: 'html' };
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) {
    return { nodes: [] as ParsedNode[], errors: ['订阅正文包含无效控制字符，请检查文本编码'], kind: 'unknown' };
  }
  return null;
}

export function invalidBase64Utf8(text: string, decoded: string): boolean {
  if (decoded.includes('\ufffd')) {
    try {
      const normalized = text.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized + '='.repeat((-normalized.length % 4 + 4) % 4);
      new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(padded), character => character.charCodeAt(0)));
    } catch { return true; }
  }
  return false;
}

export function checkImportTextBounds(text: string, base64Envelope = false): void {
  let lines = 1, lineLength = 0;
  const maxLineLength = base64Envelope ? MAX_BASE64_ENVELOPE_LENGTH : MAX_IMPORT_LINE_LENGTH;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 13 || code === 10) {
      if (code === 13 && text.charCodeAt(index + 1) === 10) index++;
      lines++;
      lineLength = 0;
      if (lines > MAX_IMPORT_LINES) throw new PublicError(`导入内容超过 ${MAX_IMPORT_LINES} 行限制`);
    } else {
      lineLength++;
      if (lineLength > maxLineLength) {
        const label = base64Envelope ? 'Base64 内容' : '单行导入内容';
        throw new PublicError(`${label}超过 ${maxLineLength} 字符限制`);
      }
    }
  }
}
