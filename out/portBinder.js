"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PortBinder = void 0;
const constants_1 = require("./constants");
/**
 * Manages binding to a local port with automatic takeover when the
 * previous process releases the port (enables sharing across extension reloads).
 */
class PortBinder {
    constructor(port, createServer, label) {
        this.server = null;
        this.retryTimer = null;
        this.stopped = false;
        this.port = port;
        this.createServer = createServer;
        this.label = label;
    }
    /** Whether this instance is currently hosting the server */
    isHost() {
        return this.server !== null;
    }
    /** Start the server (bind or poll for takeover) */
    async start() {
        await this.tryBind();
        if (this.server) {
            console.log(`[Kiro API Proxy] ${this.label} listening on 127.0.0.1:${this.port}`);
        }
        else {
            console.log(`[Kiro API Proxy] ${this.label} port ${this.port} in use — reusing shared proxy; will auto-take-over if it closes`);
            this.startTakeoverPolling();
        }
    }
    tryBind() {
        return new Promise((resolve) => {
            const srv = this.createServer();
            const errorHandler = (_err) => {
                this.server = null;
                resolve();
            };
            srv.once('error', errorHandler);
            srv.listen(this.port, '127.0.0.1', () => {
                srv.removeListener('error', errorHandler);
                srv.on('error', (err) => {
                    console.error(`[Kiro API Proxy] ${this.label} server error:`, err.message);
                });
                this.server = srv;
                resolve();
            });
        });
    }
    startTakeoverPolling() {
        if (this.retryTimer)
            return;
        this.retryTimer = setInterval(async () => {
            if (this.stopped || this.server) {
                this.clearTimer();
                return;
            }
            await this.tryBind();
            if (this.server) {
                this.clearTimer();
                console.log(`[Kiro API Proxy] ${this.label} took over port ${this.port} (previous host closed)`);
            }
        }, constants_1.PORT_TAKEOVER_INTERVAL);
    }
    clearTimer() {
        if (this.retryTimer) {
            clearInterval(this.retryTimer);
            this.retryTimer = null;
        }
    }
    /** Stop the server */
    async stop() {
        this.stopped = true;
        this.clearTimer();
        if (this.server) {
            await new Promise((resolve) => this.server.close(() => resolve()));
            this.server = null;
        }
    }
}
exports.PortBinder = PortBinder;
//# sourceMappingURL=portBinder.js.map