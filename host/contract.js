/**
 * contract.ts — 扩展宿主缝的类型面（不 import fastify：缝层只保证这几个形状）。
 * req.body 已由宿主缝收成原始 Buffer（JSON 路由自己 toString('utf8') 解析）；
 * reply 的链式 header/type/status/send 与 FastifyReply 同形。
 */
export {};
