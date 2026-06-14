import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

const DEBUG_FILE_PATH = path.join(os.tmpdir(), 'kiro-api-proxy-debug.jsonl');

/** Get debug log file path */
export function getDebugLogPath(): string {
  return DEBUG_FILE_PATH;
}

/** Check if debug logging is enabled */
export function isDebugEnabled(): boolean {
  return vscode.workspace.getConfiguration('kiroApiProxy').get('debug', false);
}

/** Redact sensitive headers for logging */
export function redactHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string | string[] | undefined> {
  const result: Record<string, string | string[] | undefined> = {};
  for (const [key, val] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if ((lower === 'x-api-key' || lower === 'authorization') && val) {
      const str = String(val);
      const suffix = str.length > 12 ? str.slice(-4) : '';
      result[key] = `***redacted(${str.length} chars, …${suffix})`;
    } else {
      result[key] = val;
    }
  }
  return result;
}

/** Write a debug log entry */
export function debugLog(entry: Record<string, unknown>): void {
  if (isDebugEnabled()) {
    try {
      const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
      fs.appendFileSync(DEBUG_FILE_PATH, line, 'utf8');
    } catch { /* silent */ }
  }
}

/** Clear the debug log file */
export function clearDebugLog(): void {
  try {
    fs.writeFileSync(DEBUG_FILE_PATH, '', 'utf8');
  } catch { /* silent */ }
}
