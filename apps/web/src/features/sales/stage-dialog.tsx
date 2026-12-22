import {
  EBARIMT_BUYERS,
  STAGE_ACTIONS,
  STAGE_RIGHTS,
  type StageAction,
} from '@tugeel/shared/sales';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckboxGroup } from '@/components/checkbox-group';
import { FormField } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { StageInput } from './pipelines-api';
import { useRoleOptions } from './role-options';

const EMPTY_STAGE: StageInput = {
  name: '',
  action: 'NONE',
  printPickList: false,
  printDeliveryNote: false,
  roles: { VIEW: [], EDIT: [], MOVE: [], HIDE: [] },
};

/**
 * A stage's settings inside the pipeline sheet (ADR-0056 #1): the name, what arriving does, which
 * documents print, who may see, edit and move. Nothing is sent until the pipeline is saved.
 */
export function StageDialog({
  stage,
  actions = STAGE_ACTIONS,
  onSave,
}: {
  stage: StageInput | null;
  /** The actions the pipeline's kind offers (ADR-0126 #1). */
  actions?: readonly StageAction[];
  onSave: (stage: StageInput) => void;
}) {
  const { t } = useTranslation();
  const options = useRoleOptions();
  const [form, setForm] = useState<StageInput>(stage ?? EMPTY_STAGE);
  const patch = (fields: Partial<StageInput>) => setForm((current) => ({ ...current, ...fields }));
  return (
    <DialogContent closeLabel={t('common.close')} size="md">
      <DialogHeader>
        <DialogTitle>
          {stage ? t('sales.boards.editStage') : t('sales.boards.newStage')}
        </DialogTitle>
      </DialogHeader>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (form.name.trim()) {
            // Only a SALE stage carries the e-Barimt switch (ADR-0185).
            const { ebarimt, ebarimtBuyer, ...rest } = form;
            onSave({
              ...rest,
              name: form.name.trim(),
              ...(form.action === 'SALE' ? { ebarimt: ebarimt === true } : {}),
              // ADR-0302: whose receipt, kept only with the switch on.
              ...(form.action === 'SALE' && ebarimt === true
                ? { ebarimtBuyer: ebarimtBuyer ?? 'CUSTOMER' }
                : {}),
            });
          }
        }}
      >
        <FormField label={t('sales.boards.name')} htmlFor="stage-name">
          <Input
            id="stage-name"
            autoFocus
            value={form.name}
            maxLength={80}
            onChange={(event) => patch({ name: event.target.value })}
          />
        </FormField>
        <FormField
          label={t('sales.boards.action')}
          htmlFor="stage-action"
          hint={t(`sales.stageActionHints.${form.action}`)}
        >
          <NativeSelect
            id="stage-action"
            value={form.action}
            onChange={(event) => {
              const value = actions.find((entry) => entry === event.target.value);
              if (value) patch({ action: value });
            }}
          >
            {actions.map((value) => (
              <option key={value} value={value}>
                {t(`sales.stageActions.${value}`)}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t('sales.boards.prints')}</legend>
          <div className="flex items-center gap-2">
            <Checkbox
              id="stage-print-pick"
              checked={form.printPickList}
              onCheckedChange={(next) => patch({ printPickList: next === true })}
            />
            <Label htmlFor="stage-print-pick" className="font-normal">
              {t('sales.printKinds.PICK_LIST')}
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id="stage-print-note"
              checked={form.printDeliveryNote}
              onCheckedChange={(next) => patch({ printDeliveryNote: next === true })}
            />
            <Label htmlFor="stage-print-note" className="font-normal">
              {t('sales.printKinds.DELIVERY_NOTE')}
            </Label>
          </div>
        </fieldset>
        {form.action === 'SALE' ? (
          // ADR-0185: only a sale can ask for the invoice's e-Barimt receipt; off until ticked.
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <Checkbox
                id="stage-ebarimt"
                checked={form.ebarimt === true}
                onCheckedChange={(next) => patch({ ebarimt: next === true })}
              />
              <Label htmlFor="stage-ebarimt" className="font-normal">
                {t('sales.boards.ebarimt')}
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">{t('sales.boards.ebarimtHint')}</p>
            {form.ebarimt === true ? (
              <FormField
                label={t('sales.boards.ebarimtBuyer')}
                htmlFor="stage-ebarimt-buyer"
                hint={t('sales.boards.ebarimtBuyerHint')}
              >
                <NativeSelect
                  id="stage-ebarimt-buyer"
                  value={form.ebarimtBuyer ?? 'CUSTOMER'}
                  onChange={(event) => {
                    const value = EBARIMT_BUYERS.find((entry) => entry === event.target.value);
                    if (value) patch({ ebarimtBuyer: value });
                  }}
                >
                  {EBARIMT_BUYERS.map((value) => (
                    <option key={value} value={value}>
                      {t(`sales.boards.ebarimtBuyers.${value}`)}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            ) : null}
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">{t('sales.boards.stageRolesHint')}</p>
        {STAGE_RIGHTS.map((right) => (
          <fieldset key={right} className="flex flex-col gap-2">
            <legend className="text-sm font-medium">{t(`sales.stageRights.${right}`)}</legend>
            {right === 'HIDE' ? (
              <p className="text-xs text-muted-foreground">{t('sales.boards.stageHideHint')}</p>
            ) : null}
            <CheckboxGroup
              name={`stage-${right.toLowerCase()}`}
              options={options}
              value={form.roles[right] ?? []}
              onChange={(value) => patch({ roles: { ...form.roles, [right]: value } })}
            />
          </fieldset>
        ))}
        <DialogFooter closeLabel={t('common.cancel')}>
          <Button type="submit" disabled={!form.name.trim()}>
            {t('common.save')}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
