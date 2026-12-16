import { useCallback, useEffect, useState } from 'react';

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error ?? `Request failed: ${response.status}`);
  return body as T;
}

export function useApi<T>(path: string, refreshMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    apiRequest<T>(path)
      .then((value) => {
        setData(value);
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  }, [path]);

  useEffect(() => {
    reload();
    if (!refreshMs) return undefined;
    const timer = setInterval(reload, refreshMs);
    return () => clearInterval(timer);
  }, [reload, refreshMs]);

  return { data, error, reload };
}

export const formatUsd = (value: number | null | undefined) => (value == null ? '—' : `$${value.toFixed(2)}`);
export const formatPercent = (value: number | null | undefined) =>
  value == null ? '—' : `${Math.round(value * 100)}%`;
export const formatHours = (value: number | null | undefined) =>
  value == null ? '—' : value < 1 ? `${Math.round(value * 60)}m` : `${value.toFixed(1)}h`;

export function timeAgo(iso: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
