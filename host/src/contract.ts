/**
 * contract.ts — 扩展宿主缝的类型面（不 import fastify：缝层只保证这几个形状）。
 * req.body 已由宿主缝收成原始 Buffer（JSON 路由自己 toString('utf8') 解析）；
 * reply 的链式 header/type/status/send 与 FastifyReply 同形。
 */

export interface ExtRequest {
  method: string;
  url: string;
  query?: Record<string, unknown>;
  body: unknown;
}

export interface ExtReply {
  header(name: string, value: string): ExtReply;
  type(contentType: string): ExtReply;
  status(code: number): ExtReply;
  send(payload: unknown): unknown;
  raw: {
    writeHead(statusCode: number, headers: Record<string, string | number>): void;
    end(): void;
    destroy(): void;
  };
  request: { method: string; headers: Record<string, string | string[] | undefined> };
}

export type ExtRouteHandler = (req: ExtRequest, reply: ExtReply) => unknown | Promise<unknown>;
export type ExtFallbackHandler = (req: ExtRequest, reply: ExtReply) => boolean;

export interface ExtPaths {
  dataDir(): string;
  galleryDir(): string;
  pluginsDir(): string;
  extDir(id: string): string;
  installRoot(): string;
  logsDir(): string;
  configsDir(): string;
  inputRoot(): string;
  outRoot(): string;
  cacheDir(): string;
}

export interface ExtApi {
  id: string;
  dir: string;
  http: {
    get(path: string, handler: ExtRouteHandler): void;
    post(path: string, handler: ExtRouteHandler): void;
  };
  fallback(fn: ExtFallbackHandler): void;
  paths: ExtPaths;
  config: Record<string, unknown>;
  engine(): unknown;
  effect(fn: () => void): void;
  log: { info(message: string): void; warn(message: string): void; error(message: string): void };
}
