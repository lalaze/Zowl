"use client";

import { createContext, useContext } from "react";

export const LedgerTimeZone = createContext("UTC");

export function useLedgerTimeZone() {
  return useContext(LedgerTimeZone);
}
