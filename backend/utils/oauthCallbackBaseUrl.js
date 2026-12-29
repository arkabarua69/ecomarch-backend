const CALLBACK_PATH = /^\/api\/v1\/auth\/(?:google|facebook|discord)\/callback\/?$/i;

const normalizeOAuthCallbackBaseUrl = (value) => {
    const input = String(value || '').trim();
    if (!input) return '';

    let url;
    try {
        url = new URL(input);
    } catch (_) {
        throw new Error('Callback Base URL must be a valid HTTP or HTTPS URL.');
    }

    if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
    ) {
        throw new Error('Callback Base URL must be an HTTP or HTTPS origin without credentials, query, or fragment.');
    }

    if (url.pathname === '/' || CALLBACK_PATH.test(url.pathname)) {
        return url.origin;
    }

    throw new Error('Use the API origin only, or paste one provider callback URL.');
};

module.exports = { normalizeOAuthCallbackBaseUrl };
