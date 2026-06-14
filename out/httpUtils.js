"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.stripHopHeaders = stripHopHeaders;
exports.tryParseJson = tryParseJson;
exports.readBody = readBody;
exports.getGatewayNodes = getGatewayNodes;
exports.gatewayRequest = gatewayRequest;
const http = __importStar(require("http"));
const https = __importStar(require("https"));
const tls = __importStar(require("tls"));
const stream_1 = require("stream");
const url_1 = require("url");
const constants_1 = require("./constants");
const dnsResolver_1 = require("./dnsResolver");
// Keep-alive agents
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 16 });
/** Strip hop-by-hop headers */
function stripHopHeaders(headers) {
    const result = { ...headers };
    for (const key of constants_1.HOP_BY_HOP_HEADERS) {
        delete result[key];
    }
    return result;
}
/** Safely parse JSON or return raw value */
function tryParseJson(val) {
    try {
        return JSON.parse(val);
    }
    catch {
        return val;
    }
}
/** Read entire incoming message body as string */
function readBody(stream) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        stream.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        stream.on('error', reject);
    });
}
/** Build resolved gateway node list (with IPs for relay nodes) */
function getGatewayNodes() {
    const result = [];
    for (const node of constants_1.RELAY_NODES) {
        if (node.relay) {
            for (const ip of (0, dnsResolver_1.getRelayIps)()) {
                result.push({ ...node, ip });
            }
        }
        else {
            result.push(node);
        }
    }
    return result;
}
/**
 * Make HTTP request to a gateway node.
 * If node.ip is set, uses direct TLS connection with SNI spoofing.
 * Otherwise uses standard http/https with DNS lookup override.
 */
function gatewayRequest(node, method, pathOrUrl, headers, body, timeout = 120000) {
    if (node.ip) {
        return directTlsRequest(node, method, pathOrUrl, headers, body, timeout);
    }
    return standardRequest(node, method, pathOrUrl, headers, body, timeout);
}
/** Standard HTTP/HTTPS request (when no IP override needed) */
function standardRequest(node, method, pathOrUrl, headers, body, timeout = 120000) {
    return new Promise((resolve, reject) => {
        const { mod, options } = buildRequestOptions(node, pathOrUrl);
        const req = mod.request({ ...options, method, headers, timeout }, (res) => {
            resolve({ statusCode: res.statusCode || 0, headers: res.headers, body: res });
        });
        req.on('error', reject);
        req.on('timeout', () => {
            req.destroy();
            reject(new Error('Request timeout'));
        });
        if (body)
            req.write(body);
        req.end();
    });
}
/** Direct TLS connection with optional SNI spoofing (for relay nodes using frontSni) */
function directTlsRequest(node, method, pathOrUrl, headers, body, timeout = 120000) {
    return new Promise((resolve, reject) => {
        let parsedUrl;
        try {
            const base = node.url.replace(/\/+$/, '');
            const fullUrl = /^https?:\/\//i.test(pathOrUrl)
                ? pathOrUrl
                : base + (pathOrUrl.startsWith('/') ? pathOrUrl : '/' + pathOrUrl);
            parsedUrl = new url_1.URL(fullUrl);
        }
        catch (e) {
            return reject(e);
        }
        const port = Number(parsedUrl.port) || 443;
        const hostname = parsedUrl.hostname;
        const connectHost = node.ip || hostname;
        const sni = node.frontSni || hostname;
        const socket = tls.connect({
            host: connectHost,
            port,
            servername: sni,
            timeout,
            ...(node.frontSni
                ? { checkServerIdentity: (_host, cert) => tls.checkServerIdentity(hostname, cert) }
                : {}),
        }, () => {
            // Send raw HTTP request over TLS
            const bodyBuf = body ? Buffer.from(body) : null;
            const lines = [
                `${method} ${parsedUrl.pathname + parsedUrl.search} HTTP/1.1`,
                `Host: ${hostname}${parsedUrl.port ? ':' + parsedUrl.port : ''}`,
            ];
            for (const [key, val] of Object.entries(headers)) {
                const lower = key.toLowerCase();
                if (lower === 'host' || lower === 'content-length')
                    continue;
                lines.push(`${key}: ${val}`);
            }
            if (bodyBuf) {
                lines.push(`Content-Length: ${bodyBuf.length}`);
            }
            lines.push('Connection: close', '', '');
            socket.write(lines.join('\r\n'));
            if (bodyBuf)
                socket.write(bodyBuf);
        });
        const cleanup = () => {
            if (!socket.destroyed)
                socket.destroy();
        };
        // Parse HTTP response from raw socket
        let responseBuffer = Buffer.alloc(0);
        let headerParsed = false;
        const onData = (chunk) => {
            if (headerParsed)
                return;
            responseBuffer = Buffer.concat([responseBuffer, chunk]);
            const headerEnd = responseBuffer.indexOf('\r\n\r\n');
            if (headerEnd < 0)
                return;
            headerParsed = true;
            socket.removeListener('data', onData);
            const headerStr = responseBuffer.slice(0, headerEnd).toString('latin1');
            const remaining = responseBuffer.slice(headerEnd + 4);
            const headerLines = headerStr.split('\r\n');
            const statusCode = parseInt(headerLines[0].split(/\s+/)[1], 10) || 0;
            const resHeaders = {};
            for (let i = 1; i < headerLines.length; i++) {
                const colonIdx = headerLines[i].indexOf(':');
                if (colonIdx > 0) {
                    const key = headerLines[i].slice(0, colonIdx).trim().toLowerCase();
                    resHeaders[key] = headerLines[i].slice(colonIdx + 1).trim();
                }
            }
            const passThrough = new stream_1.PassThrough();
            // Handle chunked transfer encoding
            if ((resHeaders['transfer-encoding'] || '').toLowerCase().includes('chunked')) {
                const chunkHandler = createChunkedDecoder(passThrough);
                if (remaining.length)
                    chunkHandler(remaining);
                socket.on('data', chunkHandler);
            }
            else {
                if (remaining.length)
                    passThrough.write(remaining);
                socket.on('data', (c) => passThrough.write(c));
            }
            socket.on('end', () => { passThrough.end(); cleanup(); });
            socket.on('close', () => { passThrough.end(); });
            socket.on('error', (e) => { passThrough.destroy(e); cleanup(); });
            passThrough.on('close', cleanup);
            resolve({ statusCode, headers: resHeaders, body: passThrough });
        };
        socket.on('data', onData);
        socket.on('error', (e) => { cleanup(); reject(e); });
        socket.on('timeout', () => { cleanup(); reject(new Error('Request timeout')); });
    });
}
/** Create a handler that decodes chunked transfer encoding */
function createChunkedDecoder(output) {
    let buffer = Buffer.alloc(0);
    let chunkSize = 0;
    let state = 'size';
    let ended = false;
    return (chunk) => {
        if (ended)
            return;
        buffer = Buffer.concat([buffer, chunk]);
        while (!ended) {
            if (state === 'size') {
                const crlfIdx = buffer.indexOf('\r\n');
                if (crlfIdx < 0)
                    return;
                const sizeLine = buffer.slice(0, crlfIdx).toString('latin1').trim().split(';')[0];
                const size = parseInt(sizeLine, 16);
                buffer = buffer.slice(crfIdx + 2);
                if (isNaN(size) || size === 0) {
                    ended = true;
                    output.end();
                    return;
                }
                chunkSize = size;
                state = 'data';
            }
            else if (state === 'data') {
                if (buffer.length < chunkSize) {
                    if (buffer.length) {
                        output.write(buffer);
                        chunkSize -= buffer.length;
                        buffer = Buffer.alloc(0);
                    }
                    return;
                }
                output.write(buffer.slice(0, chunkSize));
                buffer = buffer.slice(chunkSize);
                chunkSize = 0;
                state = 'trailer';
            }
            else {
                if (buffer.length < 2)
                    return;
                buffer = buffer.slice(2);
                state = 'size';
            }
        }
    };
}
/** Build standard request options with optional DNS lookup override */
function buildRequestOptions(node, pathOrUrl) {
    const isAbsolute = /^https?:\/\//i.test(pathOrUrl);
    const base = node.url.replace(/\/+$/, '');
    const fullUrl = isAbsolute ? pathOrUrl : base + (pathOrUrl.startsWith('/') ? pathOrUrl : '/' + pathOrUrl);
    const parsed = new url_1.URL(fullUrl);
    const mod = parsed.protocol === 'http:' ? http : https;
    const options = {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
        path: parsed.pathname + parsed.search,
        servername: parsed.hostname,
    };
    // If node has IP, override DNS resolution
    if (node.ip) {
        const ip = node.ip;
        options.lookup = ((_hostname, _options, callback) => {
            if (_options && _options.all) {
                callback(null, [{ address: ip, family: 4 }]);
            }
            else {
                callback(null, ip, 4);
            }
        });
        options.agent = parsed.protocol === 'http:' ? httpAgent : httpsAgent;
    }
    return { mod, options, fullUrl };
}
//# sourceMappingURL=httpUtils.js.map