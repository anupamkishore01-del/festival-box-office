export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public seatIds: string[] = [],
  ) {
    super(message);
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const timeout = AbortSignal.timeout(10_000);
  let response: Response;
  try {
    response = await fetch("/api" + path, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    });
  } catch {
    throw new ApiError(
      "network",
      "The box office could not be reached. Check your connection and try again.",
    );
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(
      body.code ?? "server",
      body.message ?? "The request failed. Try again.",
      body.seatIds,
    );
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError(
      "network",
      "The box office did not return a complete response. Try again.",
    );
  }
}

export function readSaved<T>(key: string): T | null {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? "null") as T | null;
  } catch {
    return null;
  }
}

export function save(key: string, value: unknown) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The server session still restores an active hold if browser storage is unavailable.
  }
}
