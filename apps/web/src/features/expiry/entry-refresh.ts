/** Read again when entering/reopening the screen or returning to it, without polling. */
export const EXPIRY_ENTRY_REFRESH = {
  refetchOnMount: 'always',
  refetchOnWindowFocus: 'always',
  refetchOnReconnect: 'always',
} as const;
