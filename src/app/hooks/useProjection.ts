import { useEffect, useRef, useState } from "react";
import type { Projection } from "../../lib/types.ts";

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 8000;

interface Result {
  projection: Projection | null;
  /** False while a dropped connection is being re-established — the DO
   * pushes a full projection snapshot on every new connect (see
   * ledger-room.ts), so reconnecting alone is sufficient to catch up;
   * this flag only exists to let the UI say "reconnecting" rather than
   * silently sitting on stale state. */
  connected: boolean;
}

export function useProjection(taskId: string | null): Result {
  const [projection, setProjection] = useState<Projection | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    setProjection(null);
    setConnected(false);
    if (!taskId) return;

    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (cancelled) return;
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${protocol}//${location.host}/api/stream/${taskId}`);

      ws.onopen = () => {
        if (cancelled) return;
        attempt = 0;
        setConnected(true);
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        const msg = JSON.parse(event.data);
        if (msg.type === "projection") setProjection(msg.data);
      };

      ws.onclose = () => {
        if (cancelled) return;
        setConnected(false);
        // The DO sends a full snapshot on every fresh connect, so a plain
        // reconnect is enough to catch up — no separate resync call needed.
        // Jitter avoids every open tab reconnecting in lockstep after a
        // shared blip (e.g. a DO restart affecting all its connections).
        const base = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
        const delay = base + Math.random() * base * 0.25;
        attempt += 1;
        reconnectTimer = setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [taskId]);

  return { projection, connected };
}
