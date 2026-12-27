import { useEffect, useState } from 'react';
import { SearchField } from '@/components/list';
import { useStableActions } from '@/lib/use-stable-actions';

/** After the last letter: a number is typed in one go, and the boards are asked for it once. */
const PAUSE_MS = 250;

/**
 * The search of the sales page. What is being typed is its own: the page, with its hundreds of
 * cards, hears of it when the typing pauses, and at once on Enter or when it is emptied.
 */
export function WorkSearch(props: {
  /** What the page searches for now. */
  value: string;
  label: string;
  className?: string;
  onSearch: (text: string) => void;
}) {
  const [typed, setTyped] = useState(props.value);
  const [known, setKnown] = useState(props.value);
  const [sent, setSent] = useState(props.value);
  const { search } = useStableActions({
    search: (text: string) => {
      setSent(text);
      props.onSearch(text);
    },
  });
  if (known !== props.value) {
    setKnown(props.value);
    // Cleared by the page itself. What the field sent is only the page catching up: on a slow PC
    // the next letters are typed by then, and they stay.
    if (props.value !== sent) {
      setSent(props.value);
      setTyped(props.value);
    }
  }
  useEffect(() => {
    if (typed === sent) return undefined;
    const timer = window.setTimeout(() => search(typed), PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [typed, sent, search]);
  return (
    <SearchField
      className={props.className}
      aria-label={props.label}
      placeholder={props.label}
      value={typed}
      onChange={(event) => {
        setTyped(event.target.value);
        if (event.target.value === '') search('');
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') search(typed);
      }}
    />
  );
}
