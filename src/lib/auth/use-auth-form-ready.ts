"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

// The initial HTML and the hydration pass agree. Only a committed React form
// can take credentials and intercept the browser's native submission.
export function useAuthFormReady() {
  return useSyncExternalStore(subscribe, clientReady, serverReady);
}
