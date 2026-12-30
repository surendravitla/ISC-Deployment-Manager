/**
 * A run folder holds everything about one deployment: inputs, decisions and evidence.
 *
 * runs/<run-id>/
 *   bundle.json           what will be deployed (raw SPConfig format)
 *   target-before.json    export of the target before deploy = rollback point
 *   plan.json / plan.md   diff, warnings, impact preview
 *   canaries-before.json / canaries-after.json
 *   approvals.json        approve/reject decisions tied to the bundle hash
 *   deploy.json / verify.json / rollback.json
 *   audit.jsonl           append-only event log
 *   report.html           change-board report
 */
import { stillMine } from './slowdown';
import { readText } from './text';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isSealedName, open, seal } from './sealed';
import { HOST, writeAtomic, makeDir, mustBeThere, whenThere } from './shared';
import { userInfo } from 'node:os';
import { stable } from './spconfig';

export const now = (): string => new Date().toISOString();

export const canonicalHash = (doc: unknown): string => createHash('sha256').update(stable(doc)).digest('hex');

/**
 * Where an action was made: the computer and the account signed in to it. A second trace beside the SailPoint
 * person, for when a token is shared. Left out on the web server, where it would name the server for everyone.
 */
export function madeFrom(): { from?: string } {
  if (process.env.ISCDM_WEB === '1') return {};
  let account = '';
  try { account = userInfo().username; } catch { account = ''; }
  return { from: account ? `${HOST} (${account})` : HOST };
}

const lineHash = (line: string): string => createHash('sha256').update(line).digest('hex');

export interface AuditEvent {
  at: string;
  event: string;
  actor: string;
  [k: string]: unknown;
}

/** Files every page needs: anything else in them is damage, and stays with this one deployment. */
const ALWAYS_AN_OBJECT = new Set(['plan.json', 'bundle.json', 'target-before.json']);

export class Run {
  constructor(readonly dir: string) {
    makeDir(dir);
  }

  get id(): string {
    return basename(this.dir);
  }

  has(name: string): boolean {
    return existsSync(join(this.dir, name));
  }

  load<T = any>(name: string, fallback?: T): T {
    const p = join(this.dir, name);
    if (!existsSync(p)) {
      if (!existsSync(this.dir)) mustBeThere(this.dataDir);
      if (fallback !== undefined) return fallback;
      // Not there although it has to be: on a share that is just going or coming back it is, a moment later.
      try { whenThere(() => statSync(p)); } catch (e) {
        if ((e as Error).name === 'FolderAway') throw e;
        throw new Error(`${p} not found - run the earlier step first.`);
      }
    }
    try {
      const v = open<T>(this.dataDir, whenThere(() => readText(p)));
      if (ALWAYS_AN_OBJECT.has(name) && (!v || typeof v !== 'object' || Array.isArray(v))) throw new SyntaxError('not what belongs in it');
      return v;
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      // A file damaged outside the app (a disk fault, an edit by hand): said plainly, and only this deployment is affected.
      throw Object.assign(new Error(`Deployment ${this.id}: its file ${name} is damaged and can't be read. Nothing in a tenant was changed by this. Restore the file from a backup, or plan the change again under a new ticket.`), { status: 422 });
    }
  }

  save(name: string, data: unknown): string {
    whenThere(stillMine);
    const p = join(this.dir, name);
    // Written under another name first: the app stopping part-way never leaves half a file behind.
    const text = typeof data !== 'string' && isSealedName(name) ? seal(this.dataDir, data) : typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`;
    whenThere(() => writeAtomic(p, text));
    return p;
  }

  /** The data folder this run belongs to (<data>/runs/<id>), whose key seals its raw exports. */
  get dataDir(): string {
    const parent = dirname(this.dir);
    return basename(parent) === 'runs' ? dirname(parent) : parent;
  }

  audit(event: string, actor = '', details: Record<string, unknown> = {}): void {
    whenThere(stillMine);
    // The time, the event and the person are the entry's own: a detail of the same name never replaces them.
    const entry = { at: now(), event, actor };
    // Each entry carries the SHA-256 of the line before it, so a line changed or taken out later shows.
    const file = join(this.dir, 'audit.jsonl');
    whenThere(() => {
      const lines = existsSync(file) ? readText(file).split('\n').filter((l) => l.trim()) : [];
      const prev = lines.length ? lineHash(lines[lines.length - 1]) : '';
      appendFileSync(file, `${JSON.stringify({ ...entry, ...details, ...madeFrom(), ...entry, prev })}\n`);
    });
  }

  /**
   * Checks the chain of the activity entries. Returns what is wrong in plain words, or null. Entries written
   * before the chain existed are not checked; the first chained entry covers the line before it. This shows a
   * line that was changed, removed or added by hand; it can't show entries cut off the end, or a chain rebuilt
   * by someone who recomputed every hash: copies kept in evidence storage are the answer to that.
   */
  activityProblem(): string | null {
    return this.chainProblem('audit.jsonl') ?? this.chainProblem('pipeline-audit.jsonl');
  }

  private chainProblem(name: string): string | null {
    const file = join(this.dir, name);
    if (!existsSync(file)) return null;
    const lines = readText(file).split('\n').filter((l) => l.trim());
    let chained = false;
    for (let i = 0; i < lines.length; i++) {
      let e: { prev?: unknown; at?: unknown };
      try { e = JSON.parse(lines[i]); } catch {
        if (chained || i < lines.length - 1) return `Entry ${i + 1} of the activity can't be read. The record was changed outside the app or damaged.`;
        continue;
      }
      if (typeof e.prev !== 'string') {
        if (chained) return `Entry ${i + 1} of the activity (${String(e.at ?? 'no time')}) has no link to the entry before it. The record was changed outside the app.`;
        continue;
      }
      chained = true;
      const want = i === 0 ? '' : lineHash(lines[i - 1]);
      if (e.prev !== want) return `The activity record doesn't join up at entry ${i + 1} (${String(e.at ?? 'no time')}): an entry before it was changed, removed or added outside the app.`;
    }
    return null;
  }

  events(): AuditEvent[] {
    const own = this.eventsIn('audit.jsonl');
    // A deployment made by a pipeline: what the pipeline did, and what was done here, in the order it happened.
    const theirs = this.eventsIn('pipeline-audit.jsonl');
    return theirs.length ? [...theirs, ...own].sort((a, b) => String(a.at).localeCompare(String(b.at))) : own;
  }

  private eventsIn(name: string): AuditEvent[] {
    const p = join(this.dir, name);
    if (!existsSync(p)) return [];
    // A line cut short by the app stopping while it was written is left out instead of hiding the whole deployment.
    const out: AuditEvent[] = [];
    for (const l of readText(p).split('\n')) {
      if (!l.trim()) continue;
      try { const e = JSON.parse(l) as AuditEvent; if (e && typeof e.at === 'string' && typeof e.event === 'string') out.push(e); } catch { /* damaged line */ }
    }
    return out;
  }
}
