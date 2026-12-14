import { CentralError, type CentralClient } from './central.client';
import type { BoundDevice } from './devices.service';
import { KioskAuthService } from './kiosk-auth.service';

/** ADR-0360: a cashier's own new PIN at the till, checked here and kept by the centre. */
const device: BoundDevice = { id: 7, tillCode: 'К1' };
const cashier = { userId: 11, fullName: 'Д кассчин', supervisor: false, approvalCodes: false };

function setup(central: Partial<CentralClient>) {
  const never = {} as never;
  const auth = new KioskAuthService(never, never, never, never, central as CentralClient, never);
  const verifyPin = jest
    .spyOn(auth as unknown as { verifyPin: () => Promise<unknown> }, 'verifyPin')
    .mockResolvedValue({});
  return { auth, verifyPin };
}

describe('KioskAuthService.changePin', () => {
  it('refuses a weak new PIN before it checks anything', async () => {
    const changeCashierPin = jest.fn();
    const { auth, verifyPin } = setup({ changeCashierPin });
    for (const [newPin, reason] of [
      ['482915', 'SAME_AS_OLD'],
      ['111111', 'REPEATED'],
      ['123456', 'SEQUENCE'],
      ['12a456', 'FORMAT'],
    ] as const) {
      await expect(auth.changePin(device, cashier, '482915', newPin)).rejects.toMatchObject({
        code: 'POS_PIN_WEAK',
        params: { reason },
      });
    }
    expect(verifyPin).not.toHaveBeenCalled();
    expect(changeCashierPin).not.toHaveBeenCalled();
  });

  it('never asks the centre when the old PIN is wrong here', async () => {
    const changeCashierPin = jest.fn();
    const { auth, verifyPin } = setup({ changeCashierPin });
    verifyPin.mockRejectedValueOnce(new Error('POS_PIN_INVALID'));
    await expect(auth.changePin(device, cashier, '000001', '482915')).rejects.toThrow(
      'POS_PIN_INVALID',
    );
    expect(changeCashierPin).not.toHaveBeenCalled();
  });

  it('sends the cashier, both PINs and the till, and answers when it was set', async () => {
    const changeCashierPin = jest.fn().mockResolvedValue({ pinSetAt: '2026-12-14T16:00:00.000Z' });
    const { auth, verifyPin } = setup({ changeCashierPin });
    await expect(auth.changePin(device, cashier, '730241', '482915')).resolves.toEqual({
      pinSetAt: '2026-12-14T16:00:00.000Z',
    });
    expect(verifyPin).toHaveBeenCalledWith(11, '730241');
    expect(changeCashierPin).toHaveBeenCalledWith(
      { userId: 11, oldPin: '730241', newPin: '482915', tillCode: 'К1' },
      expect.any(Number),
    );
  });

  it("passes the centre's refusal on as it came", async () => {
    const changeCashierPin = jest
      .fn()
      .mockRejectedValue(
        new CentralError('wrong PIN', 401, 'POS_PIN_INVALID', { attemptsLeft: 3 }),
      );
    const { auth } = setup({ changeCashierPin });
    await expect(auth.changePin(device, cashier, '730241', '482915')).rejects.toMatchObject({
      code: 'POS_PIN_INVALID',
      params: { attemptsLeft: 3 },
    });
  });

  it('says the PIN was not changed while the centre does not answer', async () => {
    for (const error of [
      new CentralError('centre unreachable: timeout', null, null),
      new CentralError('boom', 500, 'INTERNAL_ERROR'),
    ]) {
      const { auth } = setup({ changeCashierPin: jest.fn().mockRejectedValue(error) });
      await expect(auth.changePin(device, cashier, '730241', '482915')).rejects.toMatchObject({
        code: 'POS_PIN_CHANGE_OFFLINE',
      });
    }
  });
});
