import { readFileSync } from 'node:fs';

/** Reads a UTF-8 text file, dropping the byte order mark Windows editors and PowerShell 5 may add. */
export function readText(path: string): string {
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
}
