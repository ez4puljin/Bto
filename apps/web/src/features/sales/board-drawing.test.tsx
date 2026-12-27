import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp, signedIn } from '@/test/render-app';
import {
  boardRoutes,
  cardOf,
  liveBoard,
  numberOf,
  OFFICE_ME,
  PIPELINE,
  stage,
} from '@/test/sales-fixtures';
import type * as NextStage from './next-stage-buttons';

/** The orders whose card was drawn, one entry a drawing. */
const { drawn } = vi.hoisted(() => ({ drawn: [] as string[] }));
vi.mock('./next-stage-buttons', async (original) => {
  const real = await original<typeof NextStage>();
  return {
    ...real,
    NextStageButtons: (props: Parameters<typeof NextStage.NextStageButtons>[0]) => {
      drawn.push(props.name);
      return <real.NextStageButtons {...props} />;
    },
  };
});

const IDS = Array.from({ length: 20 }, (_, index) => 30 - index);

describe('what a board draws again', () => {
  beforeEach(() => {
    drawn.length = 0;
  });

  it('draws every card of a long column, and one ticked draws no other again', async () => {
    const pipeline = { ...PIPELINE, stages: [stage(1, 'Ordered'), stage(2, 'Picked')] };
    const cards = [
      {
        stageId: 1,
        count: IDS.length,
        total: '0',
        cards: IDS.map((id) => cardOf(id, { status: 'CONFIRMED' })),
      },
      { stageId: 2, count: 0, total: '0', cards: [] },
    ];
    renderApp('/sales/boards', signedIn(OFFICE_ME, boardRoutes(liveBoard(pipeline, cards).routes)));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(IDS.length));
    expect(new Set(drawn).size).toBe(IDS.length);

    drawn.length = 0;
    const name = mn.common.selectRow.replace('{{name}}', numberOf(30));
    await userEvent.click(screen.getByRole('checkbox', { name }));
    expect(screen.getByRole('checkbox', { name })).toBeChecked();
    const others = IDS.slice(1).map(numberOf);
    expect(drawn.filter((entry) => others.includes(entry))).toEqual([]);
  });
});
