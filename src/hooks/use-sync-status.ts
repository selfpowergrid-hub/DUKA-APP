"use client";

import { useEffect, useState } from "react";
import { getStatus, subscribe, type SyncStatus } from "@/lib/sync";

/** The sync engine's status, live: online, pending work, the shop's account. */
export function useSyncStatus(): SyncStatus {
  const [status, setStatus] = useState<SyncStatus>(getStatus);
  useEffect(() => subscribe(setStatus), []);
  return status;
}
