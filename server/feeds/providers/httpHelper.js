class ProviderError extends Error {
  constructor({ provider = 'unknown', code = 'PROVIDER_ERROR', httpStatus = null, retryable = true, message = 'Provider request failed' } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = retryable;
  }
}

function classifyHttpStatus(httpStatus, providerName = 'unknown') {
  if (httpStatus === 401 || httpStatus === 403) {
    if (providerName === 'public') {
      return { code: 'CDN_BLOCKED', retryable: true };
    }
    return { code: 'AUTH_FAILED', retryable: false };
  }
  if (httpStatus === 429) {
    return { code: 'RATE_LIMITED', retryable: true };
  }
  if (httpStatus >= 500) {
    return { code: 'SERVER_ERROR', retryable: true };
  }
  return { code: 'HTTP_ERROR', retryable: true };
}

async function fetchJsonOrText(
  url,
  {
    fetchImpl = globalThis.fetch,
    headers = {},
    method = 'GET',
    body = undefined,
    timeoutMs = 2000,
    responseType = 'json',
    providerName = 'unknown'
  } = {}
) {
  if (typeof fetchImpl !== 'function') {
    throw new ProviderError({
      provider: providerName,
      code: 'NO_FETCH',
      retryable: false,
      message: 'No fetch implementation available'
    });
  }

  const start = Date.now();
  const fetchOptions = { method, headers };
  if (body !== undefined) {
    fetchOptions.body = body;
  }

  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && timeoutMs > 0) {
    fetchOptions.signal = AbortSignal.timeout(timeoutMs);
  }

  let res;
  try {
    res = await fetchImpl(url, fetchOptions);
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError' || /timeout|abort/i.test(String(err?.message || ''));
    throw new ProviderError({
      provider: providerName,
      code: isTimeout ? 'TIMEOUT' : 'TIMEOUT_OR_NETWORK',
      httpStatus: null,
      retryable: true,
      message: `${providerName} network/timeout error: ${err?.message || 'request failed'}`
    });
  }

  const latencyMs = Math.max(0, Date.now() - start);
  const status = Number(res?.status || 0);

  if (!res || !res.ok) {
    const classified = classifyHttpStatus(status, providerName);
    let snippet = '';
    try {
      if (res && typeof res.text === 'function') {
        snippet = (await res.text()).slice(0, 180);
      }
    } catch (_) {}
    throw new ProviderError({
      provider: providerName,
      code: classified.code,
      httpStatus: status || null,
      retryable: classified.retryable,
      message: `${providerName} HTTP ${status}${snippet ? `: ${snippet}` : ''}`
    });
  }

  try {
    const data = responseType === 'text' ? await res.text() : await res.json();
    return { data, status, latencyMs };
  } catch (err) {
    throw new ProviderError({
      provider: providerName,
      code: 'PARSE_ERROR',
      httpStatus: status,
      retryable: true,
      message: `${providerName} failed to parse ${responseType} response: ${err?.message || 'parse error'}`
    });
  }
}

function parseOvers(oversValue) {
  if (oversValue === null || oversValue === undefined || oversValue === '') {
    return { overs: 0, ballsInOver: 0 };
  }
  const str = String(oversValue).trim();
  const match = str.match(/(\d+)(?:\.(\d+))?/);
  if (!match) return { overs: 0, ballsInOver: 0 };
  const overs = Number(match[1]) || 0;
  const ballsRaw = match[2] !== undefined ? Number(match[2][0]) : 0;
  const ballsInOver = Math.min(5, Math.max(0, Number.isFinite(ballsRaw) ? ballsRaw : 0));
  return { overs, ballsInOver };
}

function normalizeFormat(rawFormat) {
  const s = String(rawFormat || '').toUpperCase();
  if (s.includes('TEST') || s.includes('4 DAY') || s.includes('FIRST CLASS')) return 'TEST';
  if (s.includes('ODI') || s.includes('50') || s.includes('LIST A') || s.includes('ONE DAY')) return 'ODI';
  return 'T20';
}

function formatMaxOvers(format) {
  if (format === 'ODI') return 50;
  if (format === 'TEST') return 90;
  return 20;
}

function makeShortName(name) {
  const parts = String(name || 'Player').trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return parts[0] || 'Player';
  return `${parts[0][0]}. ${parts.slice(1).join(' ')}`;
}

function makeTeamCode(name) {
  const clean = String(name || 'TEAM').replace(/[^A-Za-z0-9\s-]/g, '').trim();
  if (!clean) return 'TMA';
  const words = clean.split(/\s+/);
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  if (words[words.length - 1].toUpperCase() === 'A') {
    return `${words[0].slice(0, 3).toUpperCase()}-A`;
  }
  return words.map((w) => w[0]).join('').slice(0, 4).toUpperCase();
}

module.exports = {
  ProviderError,
  classifyHttpStatus,
  fetchJsonOrText,
  parseOvers,
  normalizeFormat,
  formatMaxOvers,
  makeShortName,
  makeTeamCode
};
