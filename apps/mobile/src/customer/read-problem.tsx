import type { StyleProp, ViewStyle } from 'react-native';
import { problemFrom } from '../api/problem';
import { serverAway } from '../api/session';
import { useCustomer } from '../state/session';
import { ProblemText } from '../ui/kit';

/**
 * Why a screen's read failed. While the server is away the line at the bottom says so once
 * (ADR-0397), so the same words are not repeated on every list.
 */
export function ReadProblem({ error, style }: { error: unknown; style?: StyleProp<ViewStyle> }) {
  const { offline } = useCustomer();
  if (!error) return null;
  const problem = problemFrom(error);
  if (offline && serverAway(problem.status)) return null;
  return <ProblemText problem={problem} style={style} />;
}
