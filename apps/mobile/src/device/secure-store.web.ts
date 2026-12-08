// The web copy of the app: expo-secure-store has nothing on the web. The session's entry
// (`bto.session.v1`) holds no token in a browser, only who signed in and a marker, the refresh token
// being the office's httpOnly cookie (`src/api/staff-auth.web.ts`, ADR-0301): it lives in
// localStorage, so the iPhone's home-screen app stays signed in after it is closed, as a phone's
// does. Everything else (a kept password) stays in sessionStorage, gone when the tab closes.

const LASTING = new Set(['bto.session.v1']);

const storeOf = (key: string): Storage => (LASTING.has(key) ? localStorage : sessionStorage);

export function getItemAsync(key: string): Promise<string | null> {
  return Promise.resolve(storeOf(key).getItem(key));
}

export function setItemAsync(key: string, value: string): Promise<void> {
  storeOf(key).setItem(key, value);
  return Promise.resolve();
}

export function deleteItemAsync(key: string): Promise<void> {
  storeOf(key).removeItem(key);
  return Promise.resolve();
}
