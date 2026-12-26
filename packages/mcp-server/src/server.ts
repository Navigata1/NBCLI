import http from 'http';
import { PolicyLoadError, type ConfidenceThresholds } from '@nsb/core';
import { checkConfidence, type CheckConfidenceInput } from './tools/check-confidence';
import { verifyAutonomy } from './tools/verify-autonomy';
import { logDecision } from './tools/log-decision';

const readBody = async (req: http.IncomingMessage) => {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
};

const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

export const startServer = (port = 3333) => {
  const server = http.createServer(async (req, res) => {
    if (!req.url || req.method !== 'POST') {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    // Optional bearer-token auth: when NSB_HTTP_TOKEN is set, require it. Plain
    // compare is fine here — the server binds to loopback only (not network-exposed).
    const token = process.env.NSB_HTTP_TOKEN;
    if (token && req.headers.authorization !== `Bearer ${token}`) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }

    const raw = await readBody(req);
    let payload: Record<string, unknown>;
    try {
      payload = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
    } catch {
      sendJson(res, 400, { error: 'Invalid JSON' });
      return;
    }

    if (req.url === '/check-confidence') {
      sendJson(res, 200, checkConfidence(payload as unknown as CheckConfidenceInput));
      return;
    }

    if (req.url === '/verify-autonomy') {
      try {
        const result = verifyAutonomy(
          payload.score as number,
          payload.thresholds as ConfidenceThresholds,
        );
        sendJson(res, 200, result);
      } catch (error) {
        if (error instanceof PolicyLoadError) sendJson(res, 503, { error: error.code });
        else sendJson(res, 400, { error: 'Invalid autonomy request' });
      }
      return;
    }

    if (req.url === '/log-decision') {
      sendJson(res, 200, logDecision(payload));
      return;
    }

    sendJson(res, 404, { error: 'Unknown endpoint' });
  });

  // Bind to loopback only — this legacy API is unauthenticated and unencrypted.
  server.listen(port, '127.0.0.1', () => {
    console.log(`NSB HTTP API listening on 127.0.0.1:${port} (loopback only; for MCP, run nsb-mcp)`);
  });

  return server;
};
