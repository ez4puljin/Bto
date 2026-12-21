import { describe, expect, it } from 'vitest';
import { nextVad, startVad, type VadState } from './vad';

function run(levels: number[], stepMs = 120): { state: VadState; actions: string[] } {
  let state = startVad(0);
  const actions: string[] = [];
  levels.forEach((level, index) => {
    const step = nextVad(state, level, (index + 1) * stepMs);
    state = step.state;
    actions.push(step.action);
  });
  return { state, actions };
}

describe('voice end detection', () => {
  it('finishes after a quiet spell that follows speech', () => {
    const quiet = Array<number>(10).fill(-58);
    const speech = Array<number>(8).fill(-25);
    const { actions } = run([...quiet, ...speech, ...quiet]);
    expect(actions.indexOf('finish')).toBeGreaterThan(quiet.length + speech.length);
  });

  it('does not finish while nothing was said', () => {
    const { actions } = run(Array<number>(50).fill(-58));
    expect(actions).not.toContain('finish');
  });

  it('learns a noisy room: its noise is not speech, a voice over it is', () => {
    const noisy = Array<number>(40).fill(-35);
    expect(run(noisy).actions).not.toContain('finish');
    const voice = Array<number>(8).fill(-15);
    const { actions } = run([...noisy, ...voice, ...noisy]);
    expect(actions).toContain('finish');
  });

  it('restarts an idle recording', () => {
    const { actions } = run(Array<number>(200).fill(-58));
    expect(actions).toContain('restart');
  });

  it('ignores a phone that reports no level', () => {
    const state = startVad(0);
    expect(nextVad(state, undefined, 30_000).action).toBe('none');
  });
});
