const REQUEST_TIMEOUT_MS = 8000;

export const YASNO_BASE = "https://app.yasno.ua/api/blackout-service/public/shutdowns";

export const fetchJson = async (url: string, fetchImpl: typeof fetch): Promise<unknown> => {
  const response = await fetchImpl(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from outage API`);
  }

  return await response.json();
};
