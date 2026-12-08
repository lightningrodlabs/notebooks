/** What the rich text note last knew about whether its body round trips through the editor. */
export interface RoundTripGate {
  /** The body `roundTrips` describes; undefined when it was not checked. */
  checkedBody: string | undefined;
  roundTrips: boolean;
}

/**
 * The gate after a render with `body`. The check (two full parse-and-serialize
 * passes) runs only when `check` is set: while suggesting, and once when the
 * user turns Suggesting on. Otherwise a changed body is unknown again, and the
 * Suggesting button is enabled so the user can press it and have it checked.
 */
export function nextRoundTripGate(prev: RoundTripGate, body: string, check: boolean, roundTrips: () => boolean): RoundTripGate {
  if (body === prev.checkedBody) return prev;
  if (!check) return prev.checkedBody === undefined ? prev : { checkedBody: undefined, roundTrips: true };
  return { checkedBody: body, roundTrips: roundTrips() };
}
