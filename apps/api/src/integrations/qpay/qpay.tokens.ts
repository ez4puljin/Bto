/** `fetch` as the QPay client uses it; tests give a fake server's, never the network. */
export const QPAY_FETCH = Symbol('QPAY_FETCH');
/** The merchant's account from the environment, or null when QPay is off. */
export const QPAY_CONFIG = Symbol('QPAY_CONFIG');
