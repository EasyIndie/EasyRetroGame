export { buildTestRom } from '../../tools/test-rom.ts'

import { buildTestRom } from '../../tools/test-rom.ts'

/** 每个测试文件复用同一份 ROM 字节，避免重复生成。 */
export const TEST_ROM = buildTestRom()
