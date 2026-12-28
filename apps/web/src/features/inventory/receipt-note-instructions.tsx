import { Plus } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { FormField } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

/** As the server takes them (ADR-0419). */
const MAX_LENGTH = 2000;
const EXAMPLES = ['gross', 'lines', 'note'] as const;

/**
 * What the person tells the model about a delivery note, in their own words (ADR-0419): the text,
 * ready sentences that add themselves to it, and whether it is kept for the supplier's next notes.
 */
export function NoteInstructionsField(props: {
  value: string;
  onChange: (value: string) => void;
  keep: boolean;
  onKeep: (keep: boolean) => void;
  /** The supplier's kept instructions, when the text differs from them. */
  kept?: string | null;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const { value, disabled } = props;
  const text = value.trim();
  const add = (sentence: string) => props.onChange(text ? `${text}\n${sentence}` : sentence);
  return (
    <div className="flex flex-col gap-2">
      <FormField
        label={t('inventory.noteReading.instructions.label')}
        htmlFor={id}
        hint={t('inventory.noteReading.instructions.hint')}
      >
        <Textarea
          id={id}
          value={value}
          maxLength={MAX_LENGTH}
          disabled={disabled}
          placeholder={t('inventory.noteReading.instructions.placeholder')}
          onChange={(event) => props.onChange(event.target.value)}
        />
      </FormField>
      <div
        role="group"
        aria-label={t('inventory.noteReading.instructions.examples.label')}
        className="flex flex-wrap items-center gap-2"
      >
        {EXAMPLES.map((example) => {
          const sentence = t(`inventory.noteReading.instructions.examples.${example}.text`);
          return (
            <Button
              key={example}
              variant="outline"
              size="xs"
              title={sentence}
              disabled={disabled || value.includes(sentence)}
              onClick={() => add(sentence)}
            >
              <Plus />
              {t(`inventory.noteReading.instructions.examples.${example}.name`)}
            </Button>
          );
        })}
        {props.kept && props.kept !== text ? (
          <Button
            variant="outline"
            size="xs"
            disabled={disabled}
            onClick={() => props.onChange(props.kept ?? '')}
          >
            {t('inventory.noteReading.instructions.useKept')}
          </Button>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-keep`}
          checked={props.keep}
          disabled={disabled}
          onCheckedChange={(checked) => props.onKeep(checked === true)}
        />
        <Label htmlFor={`${id}-keep`} className="font-normal">
          {t('inventory.noteReading.instructions.keep')}
        </Label>
      </div>
    </div>
  );
}
