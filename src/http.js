// Small fetch wrapper: timeouts, and errors a human can read.
export class ApiError extends Error {
  constructor(message, { status = 0, code = '' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function requestJson(service, url, options = {}, timeoutMs = 60_000) {
  let res;
  try {
    res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const why = err.name === 'TimeoutError' ? 'took too long to answer' : 'could not be reached';
    throw new ApiError(`${service} ${why}. Check your internet and try again.`, { code: 'network' });
  }
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* handled below */
  }
  if (!res.ok || body === null) {
    const e = body?.error;
    const message =
      (typeof e === 'string' ? body.error_description || e : e?.message) || body?.message || `returned an unexpected answer (${res.status})`;
    throw new ApiError(`${service}: ${message}`, {
      status: res.status,
      code: body?.error_code || e?.code || e?.errors?.[0]?.reason || '',
    });
  }
  return body;
}
