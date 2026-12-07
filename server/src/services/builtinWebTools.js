const { validateExternalUrl, safeExternalFetch, readBoundedText } = require('../utils/ssrfGuard');

const WIKI_USER_AGENT = 'ForgeAI/1.0 (https://forge-ai-five-lac.vercel.app)';
const WEB_TOOL_TIMEOUT_MS = 10000;
const MAX_WEB_TEXT_CHARS = 6000;

function stripHtmlToText(html = '') {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Free, zero-API-key Wikipedia search + top article summary fetcher.
 */
async function executeWikipediaSearch({ query, limit = 3 } = {}) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    return { success: false, error: 'Search query is required.' };
  }

  const safeLimit = Math.max(1, Math.min(5, Number(limit) || 3));
  const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=${safeLimit}&srsearch=${encodeURIComponent(cleanQuery)}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), WEB_TOOL_TIMEOUT_MS);

  try {
    const res = await safeExternalFetch(searchUrl, {
      headers: { 'User-Agent': WIKI_USER_AGENT, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { success: false, error: `Wikipedia search failed with HTTP ${res.status}` };
    }

    const data = await res.json();
    const rawResults = Array.isArray(data.query?.search) ? data.query.search : [];
    const results = rawResults.map((item) => ({
      title: item.title,
      snippet: stripHtmlToText(item.snippet),
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(item.title || '').replace(/ /g, '_'))}`,
    }));

    let topArticleSummary = '';
    if (results.length > 0) {
      try {
        const slug = encodeURIComponent(String(results[0].title || '').replace(/ /g, '_'));
        const summaryRes = await safeExternalFetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${slug}`, {
          headers: { 'User-Agent': WIKI_USER_AGENT, Accept: 'application/json' },
          signal: controller.signal,
        });
        if (summaryRes.ok) {
          const summaryData = await summaryRes.json();
          topArticleSummary = String(summaryData.extract || '').slice(0, 2500);
        }
      } catch {
        // Ignore optional summary failure when search results already succeeded
      }
    }

    return {
      success: true,
      query: cleanQuery,
      topArticleSummary,
      results,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Fetches a public web page or JSON endpoint (SSRF-guarded) and extracts clean text.
 */
async function executeFetchPublicUrl({ url } = {}) {
  const safeUrl = await validateExternalUrl(url);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), WEB_TOOL_TIMEOUT_MS);

  try {
    const res = await safeExternalFetch(safeUrl, {
      headers: { 'User-Agent': WIKI_USER_AGENT },
      signal: controller.signal,
    });
    const contentType = res.headers.get('content-type') || 'text/plain';
    const rawText = await readBoundedText(res, 256 * 1024);

    if (!res.ok) {
      return {
        success: false,
        status: res.status,
        error: `Public URL fetch failed with HTTP ${res.status}`,
      };
    }

    const cleaned = contentType.includes('html') ? stripHtmlToText(rawText) : rawText.trim();
    const text =
      cleaned.length > MAX_WEB_TEXT_CHARS
        ? `${cleaned.slice(0, MAX_WEB_TEXT_CHARS)}...[truncated]`
        : cleaned;

    return {
      success: true,
      url: safeUrl,
      contentType,
      text,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

module.exports = {
  executeWikipediaSearch,
  executeFetchPublicUrl,
  stripHtmlToText,
};
