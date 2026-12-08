import { describe, expect, it, vi } from 'vitest';
import { nextRoundTripGate, RoundTripGate } from './round-trip-gate';

const unknown: RoundTripGate = { checkedBody: undefined, roundTrips: true };

describe('nextRoundTripGate', () => {
  it('does not check in Editing mode', () => {
    const check = vi.fn(() => false);
    expect(nextRoundTripGate(unknown, 'a', false, check)).toBe(unknown);
    expect(check).not.toHaveBeenCalled();
  });

  it('checks once per body while checking', () => {
    const check = vi.fn(() => false);
    const g = nextRoundTripGate(unknown, '1. a\n1. b', true, check);
    expect(g).toEqual({ checkedBody: '1. a\n1. b', roundTrips: false });
    expect(nextRoundTripGate(g, '1. a\n1. b', true, check)).toBe(g);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('forgets a result once the body changes in Editing mode, so Suggesting can be pressed again', () => {
    const lossy: RoundTripGate = { checkedBody: '1. a\n1. b', roundTrips: false };
    const check = vi.fn(() => true);
    expect(nextRoundTripGate(lossy, '1. a\n2. b', false, check)).toEqual(unknown);
    expect(check).not.toHaveBeenCalled();
  });
});
