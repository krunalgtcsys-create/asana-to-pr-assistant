"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ticketsApi, type TicketPage } from "@/lib/tickets";
import type { Ticket } from "@/types/ticket";

type Pending = "inbox" | "open" | "create" | "analyze" | "save" | "approve" | "export";
const initialPage = { items: [], total: 0, page: 1, pageSize: 10 };

export function useWorkbench() {
  const [result, setResult] = useState<TicketPage>(initialPage);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<Ticket | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const lock = useRef(false);
  const select = useCallback((ticket: Ticket) => {
    setActive(ticket);
    setResult((previous) => ({ ...previous, items: previous.items.map((item) => item.id === ticket.id ? ticket : item) }));
  }, []);
  const run = useCallback(async (action: Pending, work: () => Promise<void>) => {
    if (lock.current) return false;
    lock.current = true;
    setPending(action);
    setError("");
    setNotice("");
    try { await work(); return true; }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Something went wrong. Try again."); return false; }
    finally { lock.current = false; setPending(null); }
  }, []);
  const refresh = useCallback((page: number, search: string, size = 10) => run("inbox", async () => {
    const data = await ticketsApi.list(page, size, search);
    setResult(data);
    setQuery(search);
  }), [run]);
  useEffect(() => { void refresh(1, ""); }, [refresh]);
  return { result, query, active, pending, error, notice, setNotice, select, run, refresh };
}
