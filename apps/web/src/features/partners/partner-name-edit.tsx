import { Pencil } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogFormFooter, FormField } from '@/components/form';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { usePartnersMutations } from './api';
import { fieldOfDuplicate } from './partner-schema';

const MAX_NAME = 200;

/**
 * The pencil beside a customer's or a supplier's name (ADR-0431, owner 2026-12-31): the name alone,
 * without opening the whole «Үндсэн мэдээлэл» form. A supplier and its buyer card bear one name,
 * so `both` says that the two change together.
 */
export function PartnerNameEdit(props: {
  of: 'customer' | 'supplier';
  id: number;
  name: string;
  both: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const title = t(`partners.rename.${props.of}`);
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0 text-muted-foreground print:hidden"
        aria-label={title}
        title={title}
        onClick={() => setOpen(true)}
      >
        <Pencil />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent closeLabel={t('common.close')} size="md">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{t('partners.rename.description')}</DialogDescription>
          </DialogHeader>
          <NameForm {...props} onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

function NameForm(props: {
  of: 'customer' | 'supplier';
  id: number;
  name: string;
  both: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = usePartnersMutations();
  const action = useAction();
  const [name, setName] = useState(props.name);
  const mutation = props.of === 'supplier' ? mutations.updateSupplier : mutations.updateCustomer;
  const typed = name.trim();
  const taken =
    action.problem?.code === 'DUPLICATE_VALUE' &&
    fieldOfDuplicate(action.problem.params?.constraint) === 'name';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (typed === '') return;
    if (typed === props.name) {
      props.onClose();
      return;
    }
    const saved = await action.run(async () => {
      const { name: now } = await mutation.mutateAsync({ id: props.id, body: { name: typed } });
      toast.success(t('partners.rename.saved', { name: now }));
    });
    if (saved) props.onClose();
  };

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
      <FormField
        label={t(`partners.${props.of}.name`)}
        htmlFor="partner-rename"
        hint={props.both ? t('partners.rename.both') : undefined}
        error={
          taken ? 'validation.supplierNameTaken' : typed === '' ? 'validation.required' : undefined
        }
      >
        <Input
          id="partner-rename"
          autoComplete="off"
          autoFocus
          maxLength={MAX_NAME}
          value={name}
          onChange={(event) => {
            action.clear();
            setName(event.target.value);
          }}
        />
      </FormField>
      <ProblemAlert problem={taken ? null : action.problem} />
      <DialogFormFooter
        pending={mutation.isPending}
        disabled={typed === ''}
        onCancel={props.onClose}
        submitLabel={t('common.save')}
      />
    </form>
  );
}
