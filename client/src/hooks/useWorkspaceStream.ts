import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getApiUrl } from '../lib/api';

/**
 * Subscribes to the workspace-level SSE stream (GET /api/companies/:cid/events/stream)
 * using fetch ReadableStream so Bearer JWT stays strictly in headers.
 * Immediately invalidates React Query caches on live issue updates and run completions.
 */
export function useWorkspaceStream(companyId: string | null | undefined) {
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!companyId) {
      setConnected(false);
      return;
    }

    let aborted = false;
    let reconnectTimer: number | null = null;
    let activeController: AbortController | null = null;

    const connect = async () => {
      if (aborted) return;
      const controller = new AbortController();
      activeController = controller;

      const token = localStorage.getItem('token');
      const streamUrl = getApiUrl(`/api/companies/${companyId}/events/stream`);

      try {
        const headers: Record<string, string> = { Accept: 'text/event-stream' };
        if (token) headers.Authorization = `Bearer ${token}`;

        const res = await fetch(streamUrl, {
          headers,
          signal: controller.signal,
        });

        if (res.status === 401 && token) {
          aborted = true;
          localStorage.removeItem('token');
          localStorage.removeItem('user');
          localStorage.removeItem('activeCompanyId');
          window.dispatchEvent(new Event('auth:logout'));
          return;
        }
        if (res.status === 403 || res.status === 404) {
          aborted = true;
          return;
        }

        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('text/event-stream') || !res.body) {
          throw new Error(`Workspace SSE unavailable (${res.status})`);
        }

        if (!aborted) setConnected(true);
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (!aborted) {
          const { value, done } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';

          for (const frame of frames) {
            const trimmed = frame.trim();
            if (!trimmed || trimmed.startsWith(':')) continue;

            let eventType = 'message';
            let dataStr = '';
            for (const line of trimmed.split('\n')) {
              if (line.startsWith('event:')) {
                eventType = line.slice('event:'.length).trim();
              } else if (line.startsWith('data:')) {
                dataStr = line.slice('data:'.length).trim();
              }
            }

            if (
              eventType === 'issue_updated' ||
              eventType === 'run_started' ||
              eventType === 'run_completed'
            ) {
              void queryClient.invalidateQueries({ queryKey: ['issues', companyId] });
              void queryClient.invalidateQueries({ queryKey: ['agents', companyId] });
              void queryClient.invalidateQueries({ queryKey: ['runs', companyId] });
              if (dataStr) {
                try {
                  const payload = JSON.parse(dataStr) as { issueId?: string };
                  if (payload.issueId) {
                    void queryClient.invalidateQueries({ queryKey: ['issue', payload.issueId] });
                    void queryClient.invalidateQueries({ queryKey: ['comments', payload.issueId] });
                  }
                } catch {
                  // Ignore malformed optional payload
                }
              }
            }
          }
        }
      } catch {
        // Reconnect silently on transient disconnects
      } finally {
        if (!aborted) {
          setConnected(false);
          reconnectTimer = window.setTimeout(() => {
            void connect();
          }, 5000);
        }
      }
    };

    void connect();

    return () => {
      aborted = true;
      setConnected(false);
      activeController?.abort();
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
    };
  }, [companyId, queryClient]);

  return { connected };
}
