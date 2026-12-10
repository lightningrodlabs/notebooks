import { describe, it, expect } from 'vitest';
import { mainView, revealOf } from './views';

describe('mainView', () => {
  it('opens the note a WAL points at, as Moss passes it from a notification', () => {
    const doc = new Uint8Array([132, 33, 36, 1, 2, 3]);
    expect(mainView({ hrl: [new Uint8Array([132, 45, 36]), doc], context: {} })).toEqual({ type: 'note', noteHash: doc });
  });
  it('shows the notes list without one', () => {
    expect(mainView(undefined)).toEqual({ type: 'main' });
  });
});

describe('revealOf', () => {
  const hrl: [Uint8Array, Uint8Array] = [new Uint8Array([132, 45, 36]), new Uint8Array([132, 33, 36])];
  it('reads the search hit Moss passes from a match', () => {
    expect(revealOf({ hrl, context: { reveal: { query: 'apple', offset: 10 } } })).toEqual({ query: 'apple', offset: 10 });
  });
  it('ignores a WAL without one or with a malformed one', () => {
    expect(revealOf({ hrl })).toBeUndefined();
    expect(revealOf({ hrl, context: { view: 'rendered' } })).toBeUndefined();
    expect(revealOf({ hrl, context: { reveal: { query: 'a', offset: -1 } } })).toBeUndefined();
    expect(revealOf({ hrl, context: { reveal: { query: '', offset: 0 } } })).toBeUndefined();
    expect(revealOf({ hrl, context: { reveal: 'x' } })).toBeUndefined();
  });
  it('passes it on in the main view', () => {
    expect(mainView({ hrl, context: { reveal: { query: 'a', offset: 2 } } })).toEqual({ type: 'note', noteHash: hrl[1], reveal: { query: 'a', offset: 2 } });
  });
});
