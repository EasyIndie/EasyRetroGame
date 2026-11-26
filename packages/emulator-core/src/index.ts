/**
 * 浏览器/Worker 安全的公共出口：只有纯 JS 与类型，不含 node:fs 等宿主依赖。
 */
export * from './contract.ts'
export { createMockEmulator } from './mock.ts'
export { createWasmEmulator, type WasmCoreSource } from './wasm.ts'
