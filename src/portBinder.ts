import * as http from 'http';
import { PORT_TAKEOVER_INTERVAL } from './constants';

/**
 * Manages binding to a local port with automatic takeover when the
 * previous process releases the port (enables sharing across extension reloads).
 */
export class PortBinder {
  port: number;
  private createServer: () => http.Server;
  label: string;
  server: http.Server | null = null;
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(port: number, createServer: () => http.Server, label: string) {
    this.port = port;
    this.createServer = createServer;
    this.label = label;
  }

  /** Whether this instance is currently hosting the server */
  isHost(): boolean {
    return this.server !== null;
  }

  /** Start the server (bind or poll for takeover) */
  async start(): Promise<void> {
    await this.tryBind();

    if (this.server) {
      console.log(`[Kiro API Proxy] ${this.label} listening on 127.0.0.1:${this.port}`);
    } else {
      console.log(
        `[Kiro API Proxy] ${this.label} port ${this.port} in use — reusing shared proxy; will auto-take-over if it closes`,
      );
      this.startTakeoverPolling();
    }
  }

  private tryBind(): Promise<void> {
    return new Promise((resolve) => {
      const srv = this.createServer();
      const errorHandler = (_err: Error) => {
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

  private startTakeoverPolling(): void {
    if (this.retryTimer) return;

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
    }, PORT_TAKEOVER_INTERVAL);
  }

  private clearTimer(): void {
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /** Stop the server */
  async stop(): Promise<void> {
    this.stopped = true;
    this.clearTimer();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}
