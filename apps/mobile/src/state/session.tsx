import * as Crypto from 'expo-crypto';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AppState } from 'react-native';
import {
  type AnySession,
  type CustomerPrincipal,
  CustomerSession,
  type Me,
  type SessionOptions,
  type SessionState,
  StaffSession,
} from '../api/session';
import { APP } from '../config/app';
import { clientUserAgent } from '../device/install';
import {
  identityStore,
  readJson,
  SERVER_KEY,
  secureTokenStore,
  writeJson,
} from '../device/storage';
import { forgetKeptQueries } from '../customer/kept-queries';
import { forgetKept } from '../offline/files';
import { secureOrigin } from '../server/server-url';

interface SessionValue {
  /** undefined while the stored address is read; null when none is set. */
  server: string | null | undefined;
  session: AnySession | null;
  state: SessionState<Me | CustomerPrincipal>;
  setServer: (server: string | null) => Promise<void>;
  /** A production build's own server (ADR-0079 #10): no server screen, no «Сервер солих». */
  serverFixed: boolean;
}

const SessionContext = createContext<SessionValue | null>(null);

const LOADING: SessionState = { status: 'loading' };
const ANONYMOUS: SessionState = { status: 'anonymous' };
const never = () => () => undefined;

/** This build's session on a server: the rep's (`staff`) or the store's (`customer`, ADR-0085). */
function sessionOn(server: string): AnySession {
  const options: SessionOptions = {
    server,
    store: secureTokenStore,
    // Every call says which app and phone it comes from: a sign-in's session row keeps it.
    fetch: async (request, init) => {
      request.headers.set('User-Agent', await clientUserAgent());
      return fetch(request, init);
    },
    randomUUID: Crypto.randomUUID,
  };
  // Either app opens without the server from the stored identity (owner 2026-11-19, ADR-0397).
  return APP.variant === 'customer'
    ? new CustomerSession({ ...options, identity: identityStore })
    : new StaffSession({ ...options, identity: identityStore });
}

/** The server address and the session on it; a new address starts a new session. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const fixed = APP.serverFixed ? APP.defaultServer : null;
  const [server, setServerState] = useState<string | null | undefined>(fixed ?? undefined);

  useEffect(() => {
    if (fixed !== null) return;
    void readJson(SERVER_KEY).then(async (value) => {
      if (typeof value !== 'string') {
        setServerState(null);
        return;
      }
      // An outside name stored without https: every call after the sign-in was refused (see
      // `answeredOrigin`). The address moves to https before the session starts on it.
      const server = await secureOrigin(value, fetch);
      if (server !== value) await writeJson(SERVER_KEY, server);
      setServerState(server);
    });
  }, [fixed]);

  const session = useMemo(() => (server ? sessionOn(server) : null), [server]);

  useEffect(() => {
    if (!session) return;
    void session.restore();
    // Back in the foreground: a session opened without the server asks it again at once.
    const watch = AppState.addEventListener('change', (next) => {
      if (next === 'active') void session.reconnect();
    });
    return () => {
      watch.remove();
      session.dispose();
    };
  }, [session]);

  const state = useSyncExternalStore<SessionState<Me | CustomerPrincipal>>(
    session?.subscribe ?? never,
    session?.getSnapshot ?? (() => (server === undefined ? LOADING : ANONYMOUS)),
  );

  // The kept copy (ADR-0225 #2, ADR-0397) goes with the session: at «Гарах» and when the server
  // ended it, the prices (and the staff app's store list) are removed. The cart and the outbox stay.
  const signedInAs = useRef<number | null>(null);
  // A stored session refused at start: its user is the one in the token store.
  useEffect(() => {
    if (!server) return;
    void secureTokenStore.load().then((stored) => {
      if (stored && stored.server === server && signedInAs.current === null) {
        signedInAs.current = stored.userId;
      }
    });
  }, [server]);
  useEffect(() => {
    if (!server) return;
    if (state.status === 'signedIn') {
      signedInAs.current = state.userId;
      return;
    }
    if (state.status === 'anonymous' && state.reason && signedInAs.current !== null) {
      const userId = signedInAs.current;
      signedInAs.current = null;
      void (APP.variant === 'staff' ? forgetKept : forgetKeptQueries)(server, userId);
    }
  }, [state, server]);

  const setServer = useCallback(
    async (value: string | null) => {
      if (fixed !== null) return;
      await writeJson(SERVER_KEY, value);
      setServerState(value);
    },
    [fixed],
  );

  const value = useMemo(
    () => ({ server, session, state, setServer, serverFixed: fixed !== null }),
    [server, session, state, setServer, fixed],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession outside SessionProvider');
  return value;
}

/**
 * The rep's signed-in session; screens under (staff) only render once there is one. `offline`:
 * opened or kept without the server (the note shows; the session tries again by itself).
 */
export function useSignedIn() {
  const { session, server } = useSession();
  const state = session?.kind === 'staff' ? session.getSnapshot() : null;
  if (session?.kind !== 'staff' || state?.status !== 'signedIn' || !server) {
    throw new Error('a staff screen rendered without a staff session');
  }
  return { session, me: state.me, server, offline: state.offline === true };
}

/**
 * The store's signed-in session in «Bto300»; screens under (customer) only render once there is one.
 * `offline`: opened or kept without the server (ADR-0397).
 */
export function useCustomer() {
  const { session, server } = useSession();
  const state = session?.kind === 'customer' ? session.getSnapshot() : null;
  if (session?.kind !== 'customer' || state?.status !== 'signedIn' || !server) {
    throw new Error('a store screen rendered without a store session');
  }
  return {
    session,
    me: state.me,
    accountId: state.userId,
    server,
    offline: state.offline === true,
  };
}
