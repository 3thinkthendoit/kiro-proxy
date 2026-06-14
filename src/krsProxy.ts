import * as http from 'http';
import * as https from 'https';
import * as vscode from 'vscode';
import { URL } from 'url';
import { StringDecoder } from 'string_decoder';
import { PortBinder } from './portBinder';
import { getApiConfig, apiRequest, buildAuthHeaders, readBody, tryParseJson, stripHopHeaders, isApiConfigured } from './apiProvider';
import { getConfig, resolveModelId } from './modelManager';
import { debugLog, isDebugEnabled, redactHeaders } from './debug';
import { getStreamParser, storeCapturedThinking, AnthropicStreamParser } from './streamParsers';
import { buildUpstreamRequest, getConversationId, getKiroModelId } from './protocolConverters';
import { writeEvent, encodeExceptionMessage, encodeEventMessage } from './eventStreamEncoder';
import { EVENT_STREAM_CONTENT_TYPE, KIRO_KRS_UPSTREAM } from './constants';

/** KRS Proxy: intercepts Kiro Runtime Service calls and routes to user's API */
export class KrsProxy {
  private binder: PortBinder;
  private context: vscode.ExtensionContext;

  constructor(port: number, context: vscode.ExtensionContext) {
    this.context = context;
    this.binder = new PortBinder(
      port,
      () => http.createServer((req, res) => this.handleRequest(req, res)),
      'KRS',
    );
  }

  start(): Promise<void> {
    return this.binder.start();
  }

  stop(): Promise<void> {
    return this.binder.stop();
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const path = req.url || '/';
    const method = req.method || 'GET';

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');

    if (method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    let body = '';
    req.on('data', (chunk) => { body += chunk.toString(); });
    req.on('end', async () => {
      try {
        if (!getConfig().get('enabled', true)) {
          this.forwardToOfficial(req, res, body);
          return;
        }

        switch (path) {
          case '/generateAssistantResponse':
          case '/SendMessageStreaming':
            await this.handleGenerateAssistantResponse(res, body);
            break;
          default:
            console.log(`[Kiro API Proxy] Unhandled endpoint: ${method} ${path}`);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{}');
        }
      } catch (e: any) {
        console.error('[Kiro API Proxy] Error:', e.message);
        res.writeHead(500, {
          'Content-Type': 'application/json',
          'x-amzn-errortype': 'InternalServerException',
        });
        res.end(JSON.stringify({ __type: 'InternalServerException', message: e.message }));
      }
    });
  }

  /** Forward to Kiro official when extension is disabled */
  private forwardToOfficial(req: http.IncomingMessage, res: http.ServerResponse, body: string): void {
    const upstream = KIRO_KRS_UPSTREAM.replace(/\/+$/, '');
    const reqUrl = req.url || '/';
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(upstream + reqUrl);
    } catch {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Invalid upstream URL' }));
      return;
    }

    const bodyBuf = Buffer.from(body);
    const headers = { ...req.headers } as http.OutgoingHttpHeaders;
    headers.host = parsedUrl.host;
    if (bodyBuf.length > 0) headers['content-length'] = String(bodyBuf.length);
    else delete headers['content-length'];

    if (isDebugEnabled()) {
      debugLog({ phase: 'krs-passthrough', method: req.method, path: parsedUrl.pathname, to: parsedUrl.host });
    }

    const proxyReq = https.request(
      {
        method: req.method || 'POST',
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || 443,
        path: parsedUrl.pathname + parsedUrl.search,
        headers,
        timeout: 120_000,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, stripHopHeaders(proxyRes.headers));
        proxyRes.pipe(res);
      },
    );

    proxyReq.on('error', (e) => {
      console.error('[Kiro API Proxy] passthrough error:', e.message);
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json', 'x-amzn-errortype': 'InternalServerException' });
      }
      res.end(JSON.stringify({ message: `passthrough error: ${e.message}` }));
    });
    proxyReq.on('timeout', () => {
      proxyReq.destroy();
      if (!res.headersSent) res.writeHead(504, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'passthrough timeout' }));
    });

    if (bodyBuf.length > 0) proxyReq.write(bodyBuf);
    proxyReq.end();
  }

  /** Main handler: Kiro request → upstream API → stream back */
  private async handleGenerateAssistantResponse(res: http.ServerResponse, body: string): Promise<void> {
    let requestBody: any;
    try {
      requestBody = JSON.parse(body);
    } catch {
      res.writeHead(400);
      res.end('Invalid JSON');
      return;
    }

    // No API key → show setup message
    if (!isApiConfigured()) {
      const convId = getConversationId(requestBody);
      this.writeSetupMessage(res, convId);
      return;
    }

    const convId = getConversationId(requestBody);
    const kiroModelId = getKiroModelId(requestBody);
    console.log(`[Kiro API Proxy] GenerateAssistantResponse: convId=${convId} model=${kiroModelId}`);

    const upstream = buildUpstreamRequest(requestBody);
    const apiConfig = getApiConfig();
    const headers = buildAuthHeaders(upstream.owner, apiConfig.apiKey);
    const requestBodyStr = JSON.stringify(upstream.body);
    console.log(`[Kiro API Proxy] → [${upstream.owner}] ${upstream.path} model=${upstream.model}`);

    const debugMode = isDebugEnabled();
    if (debugMode) {
      debugLog({
        phase: 'request',
        conversationId: convId,
        kiroModelId,
        owner: upstream.owner,
        path: upstream.path,
        upstreamModel: upstream.model,
        upstreamHeaders: redactHeaders(headers as any),
        incomingKiroRequest: requestBody,
        upstreamRequestBody: tryParseJson(requestBodyStr),
      });
    }

    try {
      const response = await apiRequest(
        upstream.owner,
        'POST',
        upstream.path,
        headers,
        requestBodyStr,
        120_000,
      );

      // Handle upstream error
      if (!(response.statusCode >= 200 && response.statusCode < 300)) {
        const errBody = await readBody(response.body);
        console.error(`[Kiro API Proxy] Upstream error ${response.statusCode}: ${errBody}`);

        if (debugMode) {
          debugLog({
            phase: 'upstream-error',
            conversationId: convId,
            status: response.statusCode,
            responseBody: tryParseJson(errBody),
          });
        }

        res.writeHead(response.statusCode || 502, {
          'Content-Type': 'application/json',
          'x-amzn-errortype': 'InternalServerException',
        });
        res.end(
          JSON.stringify({
            __type: 'InternalServerException',
            message: `Upstream API error: ${response.statusCode} ${errBody}`,
          }),
        );
        return;
      }

      // Stream response
      res.writeHead(200, {
        'Content-Type': EVENT_STREAM_CONTENT_TYPE,
        'Transfer-Encoding': 'chunked',
      });

      const bodyStream = response.body;
      const parser = getStreamParser(upstream.owner, convId, upstream.model);
      let lineBuffer = '';
      let rawResponse = '';
      const decoder = new StringDecoder('utf8');

      const onData = (chunk: Buffer) => {
        const text = decoder.write(chunk);
        if (debugMode) rawResponse += text;
        lineBuffer += text;
        const lines = lineBuffer.split('\n');
        lineBuffer = lines.pop() || '';
        for (const line of lines) {
          for (const event of parser.processLine(line)) {
            writeEvent(res, event);
          }
        }
      };

      const onEnd = () => {
        lineBuffer += decoder.end();
        if (lineBuffer.trim()) {
          for (const event of parser.processLine(lineBuffer)) writeEvent(res, event);
        }
        for (const event of parser.flush()) writeEvent(res, event);

        if (parser instanceof AnthropicStreamParser) {
          const { toolUseIds, blocks } = parser.getCapturedThinking();
          storeCapturedThinking(toolUseIds, blocks);
        }

        if (debugMode) {
          debugLog({
            phase: 'upstream-response',
            conversationId: convId,
            status: response.statusCode,
            rawUpstreamResponse: rawResponse,
          });
        }
        res.end();
      };

      bodyStream.on('data', onData);
      bodyStream.on('end', onEnd);
      bodyStream.on('error', (e) => {
        console.error('[Kiro API Proxy] Stream read error:', e.message);
        res.write(encodeExceptionMessage('InternalServerException', { message: `Stream error: ${e.message}` }));
        res.end();
      });

      const cleanup = () => {
        if (typeof bodyStream.destroy === 'function') bodyStream.destroy();
      };
      res.on('close', cleanup);
      res.on('error', cleanup);
    } catch (e: any) {
      console.error('[Kiro API Proxy] Fetch error:', e.message);
      res.writeHead(502, {
        'Content-Type': 'application/json',
        'x-amzn-errortype': 'InternalServerException',
      });
      res.end(JSON.stringify({ __type: 'InternalServerException', message: `Failed to reach upstream: ${e.message}` }));
    }
  }

  private writeSetupMessage(res: http.ServerResponse, conversationId: string): void {
    const message = `# Kiro API Proxy — Setup Required

Configure your API in the Kiro Model Config sidebar.

1. Enter your API key
2. Select API type (Anthropic / OpenAI / Gemini)
3. Optionally set a custom base URL
4. Map Kiro models to upstream models
5. Enable the proxy toggle

Once configured, all AI calls will route through your own API.`;

    res.writeHead(200, {
      'Content-Type': EVENT_STREAM_CONTENT_TYPE,
      'Transfer-Encoding': 'chunked',
    });
    res.write(encodeEventMessage('messageMetadataEvent', { conversationId }));
    res.write(encodeEventMessage('assistantResponseEvent', { content: message }));
    res.end();
  }
}
