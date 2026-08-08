import { useEffect, useRef, useState } from "react";
import type { Projection } from "../../lib/types.ts";

export function useProjection(taskId: string | null): Projection | null {
  const [projection, setProjection] = useState<Projection | null>(null);
  const socketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    setProjection(null);
    if (!taskId) return;

    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${location.host}/api/stream/${taskId}`);
    socketRef.current = ws;

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === "projection") setProjection(msg.data);
    };

    return () => {
      ws.close();
      socketRef.current = null;
    };
  }, [taskId]);

  return projection;
}
