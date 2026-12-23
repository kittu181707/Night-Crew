import { verifierCritiques } from '../adapters/tirion.js';

/** Bounded model explanations only: never persist free-form model diagnostics. */
export const holdReasons = verifierCritiques;
export type HoldReason = typeof holdReasons[number];
export type DecisionReason = HoldReason | 'REASON_UNAVAILABLE';

export function isHold(action: string) {
  return action === 'defer' || action === 'hold';
}
