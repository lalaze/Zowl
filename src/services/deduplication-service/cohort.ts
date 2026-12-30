import type { DeduplicationInput } from "@/services/deduplication-service";

export const SAME_MERCHANT_WINDOW_MS = 300_000;
export const UNCERTAIN_MERCHANT_WINDOW_MS = 30_000;

export type CohortCandidate = Omit<DeduplicationInput, "description"> & {
  ref: string;
  fingerprint: string;
  normalizedMerchant: string;
};

type Entry = CohortCandidate & { order: number; time: number };

/**
 * The candidates of one confirmation that come before the one being assessed
 * and will be posted. Lookups return the latest candidate, so a dense file
 * costs one step per row and removing a row only affects the rows matched to it.
 */
export function createCandidateCohort() {
  const byPlatformId = new Map<string, Map<string, Entry>>();
  const completing = new Map<string, CohortCandidate>();
  const byFingerprint = new Map<string, Entry>();
  const byWindow = new Map<string, Entry[]>();
  const sources = new Set<string>();
  let size = 0;

  function windowKey(
    candidate: Pick<CohortCandidate, "type" | "amountMinor" | "currency">,
    trait: string,
    windowMs: number,
    slot: number,
  ) {
    return `${windowMs}|${slot}|${candidate.type}|${candidate.amountMinor}|${candidate.currency}|${trait}`;
  }

  function add(candidate: CohortCandidate) {
    const entry = {
      ...candidate,
      order: size++,
      time: Date.parse(candidate.transactionTime),
    };
    sources.add(entry.source);
    byFingerprint.set(entry.fingerprint, entry);
    if (entry.platformTransactionId) {
      const bySource = byPlatformId.get(entry.platformTransactionId) ?? new Map<string, Entry>();
      bySource.set(entry.source, entry);
      byPlatformId.set(entry.platformTransactionId, bySource);
    }
    for (const windowMs of [SAME_MERCHANT_WINDOW_MS, UNCERTAIN_MERCHANT_WINDOW_MS]) {
      const slot = Math.floor(entry.time / windowMs);
      for (const trait of [`merchant:${entry.normalizedMerchant}`, `source:${entry.source}`]) {
        const key = windowKey(entry, trait, windowMs, slot);
        const entries = byWindow.get(key);
        if (entries) entries.push(entry);
        else byWindow.set(key, [entry]);
      }
    }
  }

  function paymentKey(candidate: CohortCandidate) {
    return candidate.platformTransactionId
      ? `${candidate.source}|${candidate.type}|${candidate.platformTransactionId}`
      : null;
  }

  /**
   * A candidate that completes a payment recorded elsewhere. It posts nothing
   * itself, so only a candidate with the same platform ID and type matches it.
   */
  function addCompleting(candidate: CohortCandidate) {
    const key = paymentKey(candidate);
    if (key) completing.set(key, candidate);
  }

  function latest(candidate: CohortCandidate, trait: string, windowMs: number) {
    const time = Date.parse(candidate.transactionTime);
    const slot = Math.floor(time / windowMs);
    let found: Entry | undefined;
    for (const nearSlot of [slot, slot - 1, slot + 1]) {
      const entries = byWindow.get(windowKey(candidate, trait, windowMs, nearSlot)) ?? [];
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index]!;
        if (found && entry.order < found.order) break;
        if (Math.abs(entry.time - time) <= windowMs) {
          found = entry;
          break;
        }
      }
    }
    return found;
  }

  /**
   * Latest first, the latest candidate of every kind the nearby rule tells
   * apart: same merchant, no merchant, and each payment source.
   */
  function nearby(candidate: CohortCandidate) {
    const found = [
      latest(candidate, `merchant:${candidate.normalizedMerchant}`, SAME_MERCHANT_WINDOW_MS),
      latest(candidate, "merchant:", UNCERTAIN_MERCHANT_WINDOW_MS),
      ...[...sources].flatMap((source) => [
        latest(candidate, `source:${source}`, UNCERTAIN_MERCHANT_WINDOW_MS),
        latest(candidate, `source:${source}`, SAME_MERCHANT_WINDOW_MS),
      ]),
    ];
    return found
      .filter((entry) => entry !== undefined)
      .sort((left, right) => right.order - left.order);
  }

  function samePlatformId(candidate: CohortCandidate) {
    const completes = completing.get(paymentKey(candidate) ?? "");
    if (completes) return completes;
    const bySource = candidate.platformTransactionId
      ? byPlatformId.get(candidate.platformTransactionId)
      : undefined;
    return bySource?.get(candidate.source) ?? bySource?.values().next().value;
  }

  return {
    add,
    addCompleting,
    nearby,
    samePlatformId,
    sameFingerprint: (candidate: CohortCandidate) => byFingerprint.get(candidate.fingerprint),
  };
}

export type CandidateCohort = ReturnType<typeof createCandidateCohort>;
