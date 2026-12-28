import { readFile } from 'node:fs/promises';

/** A JSON file's content, or undefined when it is missing, unreadable or not JSON (one being written, say). */
export async function readJson<T>(f: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(f, 'utf8')) as T;
  } catch {
    return undefined;
  }
}
