'use strict';
/* Prestanista na Netlify: esta Function é só o adaptador entre o evento da
   Netlify e a mesma API do server.js (nenhuma regra de negócio aqui).
   Os dados ficam no Postgres do Neon via DATABASE_URL configurada nas
   variáveis de ambiente da Netlify — nunca neste arquivo nem no GitHub. */
const { handleApiRequest } = require('../../server');

function normalizePath(event) {
  let pathname = '';
  if (event.rawUrl) {
    try { pathname = new URL(event.rawUrl).pathname; } catch {}
  }
  if (!pathname) pathname = String(event.path || '/api/health');
  // Rewrite /api/* -> /.netlify/functions/api/:splat pode entregar o caminho
  // interno da Function; volta para o caminho público da API.
  if (pathname.startsWith('/.netlify/functions/api')) {
    const rest = pathname.slice('/.netlify/functions/api'.length);
    pathname = '/api' + (rest.startsWith('/') || rest === '' ? rest : '/' + rest);
    if (pathname === '/api') pathname = '/api/health';
  }
  try { pathname = decodeURIComponent(pathname); } catch {}
  return pathname;
}

function createHandler({ pool = null, databaseUrl } = {}) {
  return async function handler(event) {
    const headers = { ...(event.headers || {}) };
    if (event.multiValueHeaders) {
      for (const [name, values] of Object.entries(event.multiValueHeaders)) {
        if (Array.isArray(values) && values.length) headers[name] = values.join(', ');
      }
    }
    let query = '';
    if (event.rawQuery) query = event.rawQuery;
    else if (event.queryStringParameters) {
      query = new URLSearchParams(event.queryStringParameters).toString();
    }
    let body = event.body || '';
    if (body && event.isBase64Encoded) body = Buffer.from(body, 'base64').toString('utf8');
    const ip = headers['x-nf-client-connection-ip'] || headers['X-Nf-Client-Connection-Ip'] || '';
    const result = await handleApiRequest({
      method: event.httpMethod || 'GET',
      path: normalizePath(event),
      query,
      headers,
      body,
      ip,
      pool,
      databaseUrl,
    });
    return {
      statusCode: result.statusCode,
      headers: result.headers,
      multiValueHeaders: result.multiValueHeaders,
      body: result.body,
      isBase64Encoded: Boolean(result.isBase64Encoded),
    };
  };
}

exports.handler = createHandler();
exports.createHandler = createHandler;
exports.normalizePath = normalizePath;
