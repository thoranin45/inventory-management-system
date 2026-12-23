/** One entry of a scan session's local activity trail (never an AuditLog). */
export interface TrailEntry {
  id: string;
  kind: "hit" | "undo";
  text: string;
  at: string;
  /** how many one scan counted, when it was a carton's bar code; 1 when absent */
  n?: number;
}

/** The part of a persisted Stock In / Stock Out session line the scan count owns. */
export interface ScanCountLine {
  productId: number;
  /** local scan tally — NO stock moves until Save */
  count: number;
  /** setup confirmed, scanning has begun */
  started: boolean;
  trail: TrailEntry[];
}

/** How many trail entries a session keeps (newest first). */
export const TRAIL_LIMIT = 12;

/** What the next undo takes back: the newest scan that is not undone yet. */
function lastScanAmount(trail: TrailEntry[]): number {
  let undone = 0;
  for (const e of trail) {
    if (e.kind === "undo") undone += 1;
    else if (undone > 0) undone -= 1;
    else return e.n ?? 1;
  }
  return 1;
}

/**
 * The draft patch for one counted scan (+1, or +12 for a carton of twelve) or
 * one undo (-1 = take the last scan back). An undo at zero is a no-op (null)
 * and creates no trail entry. Pure: the caller supplies the entry (its id,
 * time and text).
 */
export function bumpPatch(
  cur: Pick<ScanCountLine, "count" | "trail">,
  delta: number,
  makeEntry: (kind: TrailEntry["kind"]) => TrailEntry,
): Pick<ScanCountLine, "count" | "trail"> | null {
  if (delta < 0) {
    if (cur.count === 0) return null;
    const count = Math.max(0, cur.count - lastScanAmount(cur.trail));
    return { count, trail: [makeEntry("undo"), ...cur.trail].slice(0, TRAIL_LIMIT) };
  }
  const entry = delta === 1 ? makeEntry("hit") : { ...makeEntry("hit"), n: delta };
  return { count: cur.count + delta, trail: [entry, ...cur.trail].slice(0, TRAIL_LIMIT) };
}
