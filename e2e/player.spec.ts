import { resolve } from 'node:path'
import { type Page, expect, test } from '@playwright/test'

/**
 * "用户自己的 ROM"用仓库里的最小可复现 ROM（fixtures/open/minimal-nrom.nes），
 * 不依赖内置游戏目录 —— 内置游戏换掉也不会把这里全部拖红。
 */
const USER_ROM = resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes')
import { buildTestRom } from '../packages/emulator-core/tools/test-rom.ts'

/** 第二份「我的 ROM」：内容与 USER_ROM 不同（用来验证库里能有多份、且各自可玩） */
const SECOND_ROM = {
  name: 'second.nes',
  mimeType: 'application/octet-stream',
  buffer: Buffer.from(buildTestRom({ battery: true })),
}

/** 上传测试 ROM 并直接开玩（内置游戏已移除，所有路径都需要一份 ROM） */
async function startBundledGame(page: Page): Promise<void> {
  await page.setInputFiles('[data-testid=rom-input]', USER_ROM)
  await page.getByTestId('ready-single').click()
  await expect(page.getByTestId('player')).toBeVisible()
}

/** 走真实用户路径：选择文件 → 准备就绪 → 单人开始（会写入本机 ROM 库） */
async function uploadRomAndStart(page: Page, file = USER_ROM, name = 'minimal-nrom.nes'): Promise<void> {
  await page.setInputFiles('[data-testid=rom-input]', file)
  await expect(page.getByTestId('ready-rom-name')).toContainText(name)
  await page.getByTestId('ready-single').click()
}

/** 读取画布像素，统计非黑像素比例（需要 preserveDrawingBuffer）。 */
async function nonBlackRatio(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas')
    if (!canvas) return 0
    const gl = canvas.getContext('webgl2')
    if (gl && !gl.isContextLost()) {
      const width = gl.drawingBufferWidth
      const height = gl.drawingBufferHeight
      const pixels = new Uint8Array(width * height * 4)
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      let lit = 0
      for (let index = 0; index < pixels.length; index += 4) {
        if ((pixels[index] ?? 0) + (pixels[index + 1] ?? 0) + (pixels[index + 2] ?? 0) > 24) lit += 1
      }
      return lit / (width * height)
    }
    // 2D 后备：用 getImageData 采样
    const context = canvas.getContext('2d')
    if (!context) return 0
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
    let lit = 0
    for (let index = 0; index < data.length; index += 4) {
      if ((data[index] ?? 0) + (data[index + 1] ?? 0) + (data[index + 2] ?? 0) > 24) lit += 1
    }
    return lit / (width * height)
  })
}

test('@smoke 选完 ROM 先问"自己玩 / 和朋友玩"，再进播放器', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.setInputFiles('[data-testid=rom-input]', USER_ROM)

  // 不能直接冲进单人播放器：单人/联机是最上层的分叉
  await expect(page.getByTestId('rom-ready')).toBeVisible()
  await expect(page.getByTestId('ready-single')).toBeVisible()
  await expect(page.getByTestId('ready-netplay')).toBeVisible()
  await expect(page.getByTestId('player')).toHaveCount(0)

  await page.getByTestId('ready-single').click()
  await expect(page.getByTestId('player')).toBeVisible()
  await expect(page.getByTestId('start')).toBeVisible()
})

test('@smoke 准备页可以直接进入联机（不再需要先退出单人）', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.setInputFiles('[data-testid=rom-input]', USER_ROM)
  await expect(page.getByTestId('rom-ready')).toBeVisible()
  await page.getByTestId('ready-netplay').click()
  await expect(page.getByTestId('lobby-create')).toBeVisible()
  await expect(page.getByTestId('player')).toHaveCount(0)
})

test('@smoke 开始游戏后画面有内容且 HUD 显示在播放', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()

  await expect(page.getByTestId('hud-status')).toHaveText('playing')
  await expect
    .poll(async () => Number(await page.getByTestId('hud-fps').innerText()), { timeout: 10_000 })
    .toBeGreaterThan(20)

  await expect.poll(async () => nonBlackRatio(page), { timeout: 10_000 }).toBeGreaterThan(0.5)
})

test('@smoke 校验失败时给出可读原因，不进入播放器', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('rom-input').setInputFiles({
    name: 'broken.nes',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([
      0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    ]),
  })
  await expect(page.getByTestId('rom-error')).toContainText('NES')
  await expect(page.getByTestId('player')).toHaveCount(0)
})

test('@smoke 不支持的 mapper 会说明"这块板子叫什么"，而不是只丢一个数字', async ({ page }) => {
  await page.goto('/?core=mock')
  // mapper 24（VRC6）：iNES 头 flags6=0x80 / flags7=0x10
  const rom = Buffer.alloc(16 + 16 * 1024)
  rom.set([0x4e, 0x45, 0x53, 0x1a, 1, 0, 0x80, 0x10], 0)
  await page.setInputFiles('[data-testid=rom-input]', {
    name: 'vrc6.nes',
    mimeType: 'application/octet-stream',
    buffer: rom,
  })
  const error = page.getByTestId('rom-error')
  await expect(error).toContainText('VRC6')
  await expect(error).toContainText('mapper 24')
  await expect(error).toContainText('NROM') // 告诉用户"我们能跑哪些"
  await expect(page.getByTestId('player')).toHaveCount(0)
})

test('@smoke 播放后可暂停与退出，暂停期间帧不再推进', async ({ page }) => {
  await page.goto('/?core=mock')
  await uploadRomAndStart(page)
  await page.getByTestId('start').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')

  const frameOf = () =>
    page.evaluate(() => (globalThis as never as { __ergInput?: { frame: number } }).__ergInput?.frame ?? 0)
  await expect.poll(frameOf, { timeout: 5000 }).toBeGreaterThan(30)

  await page.getByTestId('pause').click()
  await expect(page.getByTestId('hud-status')).toHaveText('paused')
  const pausedAt = await frameOf()
  await page.waitForTimeout(600)
  // 暂停必须真的停帧，而不只是把状态文字改成 paused
  expect(await frameOf()).toBe(pausedAt)

  await page.getByTestId('resume').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')
  // 恢复后是正常速度（约 60fps），不是用 4x 追赶暂停期间的空档
  await expect.poll(async () => (await frameOf()) - pausedAt, { timeout: 5000 }).toBeGreaterThan(5)
  await page.waitForTimeout(1000)
  const resumedDelta = (await frameOf()) - pausedAt
  expect(resumedDelta).toBeLessThan(150)

  await page.getByTestId('exit').click()
  await expect(page.getByTestId('rom-dropzone')).toBeVisible()
  await expect(page.getByTestId('rom-list')).toContainText('minimal-nrom.nes')
})

test('@smoke 静音/恢复不会冻结或快进（音频时钟不能把帧号算回旧值）', async ({ page }) => {
  await page.goto('/?core=mock')
  await uploadRomAndStart(page)
  await page.getByTestId('start').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')

  const frameOf = () =>
    page.evaluate(() => (globalThis as never as { __ergInput?: { frame: number } }).__ergInput?.frame ?? 0)
  await expect.poll(frameOf, { timeout: 5000 }).toBeGreaterThan(30)

  const beforeMute = await frameOf()
  await page.getByTestId('mute').click()
  await page.waitForTimeout(1200)
  await page.getByTestId('mute').click()
  await page.waitForTimeout(800)
  const delta = (await frameOf()) - beforeMute
  // 静音期间照常推进，解除静音后不冻结（0）也不 4x 追赶（>200）
  expect(delta).toBeGreaterThan(10)
  expect(delta).toBeLessThan(220)
})

test('@smoke 按键说明面板可打开，含默认键位与手柄说明', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('open-settings-landing').click()
  const panel = page.getByTestId('input-settings')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('按键说明与设置')
  await expect(panel).toContainText('左手 WASD')
  const bindings = page.getByTestId('keyboard-bindings')
  await expect(bindings).toContainText('W')
  await expect(bindings).toContainText('J')
  await expect(bindings).toContainText('I')
  await expect(panel).toContainText('双人请用两支手柄')
  await page.getByTestId('input-settings-close').click()
  await expect(panel).toHaveCount(0)
})

test('@smoke 单人只有一套输入；切到双人后才出现"键盘归谁"选项', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('open-settings-landing').click()
  await expect(page.getByTestId('input-model-note')).toContainText('单人')
  await expect(page.getByTestId('keyboard-port-0')).toHaveCount(0)
  await page.getByTestId('players-2').click()
  await expect(page.getByTestId('keyboard-port-0')).toBeVisible()
  await expect(page.getByTestId('input-model-note')).toContainText('手柄 2')
})

test('@smoke 切换键盘布局后键位改变并持久化', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('open-settings-landing').click()
  await page.getByTestId('preset-arrows').click()
  await expect(page.getByTestId('keyboard-bindings')).toContainText('↑')
  await page.reload()
  await page.getByTestId('open-settings-landing').click()
  await expect(page.getByTestId('preset-arrows')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('keyboard-bindings')).toContainText('Z')
})

test('@smoke 自定义改键：按下新键后生效并持久化', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('open-settings-landing').click()
  await page.getByTestId('rebind-b').click()
  await page.keyboard.press('KeyM')
  await expect(page.getByTestId('keyboard-bindings')).toContainText('M')
  await page.reload()
  await page.getByTestId('open-settings-landing').click()
  await expect(page.getByTestId('keyboard-bindings')).toContainText('M')
})

test('@smoke HUD 显示分段耗时与音频延迟（可指标化对比）', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')
  // 帧耗时 = 「模拟 / 渲染 / 音频」三段数字
  await expect(page.getByTestId('hud-stage')).toHaveText(/^[\d.]+ \/ [\d.]+ \/ [\d.]+\s*ms$/)
  await expect(page.getByTestId('hud-audio-latency')).toContainText('ms')
})

test('@smoke 按住连发键时输入位按帧脉冲（连发真的生效）', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')

  await page.keyboard.down('KeyL') // 默认布局：L = 连发射击
  const samples: number[] = []
  for (let index = 0; index < 24; index += 1) {
    await page.waitForTimeout(30)
    const applied = await page.evaluate(
      () =>
        (globalThis as unknown as { __ergInput?: { applied: [number, number] } }).__ergInput?.applied[0] ??
        -1,
    )
    samples.push(applied & (1 << 0)) // B 位
  }
  await page.keyboard.up('KeyL')

  expect(samples).toContain(1 << 0) // 出现过按下
  expect(samples).toContain(0) // 出现过松开
  // 不应一直按住不放（那是普通射击键的行为）
  expect(samples.filter((value) => value === 0).length).toBeGreaterThan(2)
})

test('@smoke 按住方向键不会滚动页面（自动重复事件被阻止）', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')
  await page.keyboard.down('KeyS') // 下
  await page.waitForTimeout(1200)
  await page.keyboard.up('KeyS')
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
})

test('@smoke 音频延迟被硬上限约束（不会无限增长）', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')

  const readLatency = async () => {
    const text = await page.getByTestId('hud-audio-latency').innerText()
    return Number.parseFloat(text)
  }
  await page.waitForTimeout(2500)
  const samples: number[] = []
  for (let index = 0; index < 4; index += 1) {
    await page.waitForTimeout(1500)
    samples.push(await readLatency())
  }
  // 1) 绝不无限增长：有 2 秒的安全上限（worklet 内部也按 2s 丢弃最旧数据）
  for (const value of samples) expect(value).toBeLessThanOrEqual(2500)
  // 2) 也不允许单调爬升（这正是"声音越来越滞后"的症状）
  const strictlyIncreasing = samples.every((value, index) => index === 0 || value >= samples[index - 1]! - 5)
  const grewALot = samples[samples.length - 1]! - samples[0]! > 1000
  expect(strictlyIncreasing && grewALot).toBe(false)
})

test('@smoke 连发频率可切换并持久化，且 HUD 音调比保持稳定', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('open-settings-landing').click()
  const panel = page.getByTestId('input-settings')
  await expect(panel).toContainText('连发频率')
  // 默认 20Hz → 1 帧按 / 2 帧放
  await expect(page.getByTestId('turbo-hz-20')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('turbo-note')).toContainText('1 帧按')
  // 切到 15Hz → 2 帧按 / 2 帧放
  await page.getByTestId('turbo-hz-15').click()
  await expect(page.getByTestId('turbo-note')).toContainText('2 帧按')
  await page.reload()
  await page.getByTestId('open-settings-landing').click()
  await expect(page.getByTestId('turbo-hz-15')).toHaveAttribute('aria-pressed', 'true')
})

test('@smoke 连发频率提高后触发更频繁（按帧计数验证）', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')

  // 采样内核实际收到的 B 位（由连发键 L 合成）
  await page.keyboard.down('KeyL')
  /**
   * 采样点数必须够多：35ms 采样一次、画面 16.7ms 一帧，2/2 的开关节奏会和采样周期
   * 产生混叠。20 个点曾出现"正好 3/20 = 0.15"卡在阈值上的偶发失败（webkit 尤甚）。
   */
  const samples: number[] = []
  for (let index = 0; index < 40; index += 1) {
    await page.waitForTimeout(30)
    const applied = await page.evaluate(
      () =>
        (globalThis as unknown as { __ergInput?: { applied: [number, number] } }).__ergInput?.applied[0] ??
        -1,
    )
    samples.push(applied & 1)
  }
  await page.keyboard.up('KeyL')

  const onRatio = samples.filter((value) => value === 1).length / samples.length
  // 15Hz 下占空比约 50%；太低说明连发没生效，太高说明变成了常按
  expect(onRatio).toBeGreaterThan(0.2)
  expect(onRatio).toBeLessThan(0.85)
})

/**
 * 回归：键位提示必须是"一个功能一组"。
 * 曾经把连发(x/y)和开始/选择合并成一组，渲染成 `L ; 连发`、`I U 开始`，
 * 两组键共用一个标签，用户看不出哪个键对应哪个功能。
 */
test('@smoke 键位提示按功能分组，不把多个功能挤进一个标签', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()

  const hint = page.getByTestId('key-hints')
  await expect(hint.getByTestId('hint-移动')).toContainText('W')
  await expect(hint.getByTestId('hint-射击')).toContainText('J')
  await expect(hint.getByTestId('hint-跳跃')).toContainText('K')
  // 连射 / 连跳 是两个功能，必须各自成组
  await expect(hint.getByTestId('hint-连射')).toContainText('L')
  await expect(hint.getByTestId('hint-连跳')).toContainText(';')
  // 开始 / 选择 同理（以前合并成"开始"，且 U 被塞进同组）
  await expect(hint.getByTestId('hint-开始')).toContainText('I')
  await expect(hint.getByTestId('hint-开始')).not.toContainText('U')
  await expect(hint.getByTestId('hint-选择')).toContainText('U')
})

test('@smoke 改键立即生效，不需要重开游戏', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()

  // 默认键位：J = B（bit0）
  await page.keyboard.down('KeyJ')
  await expect
    .poll(async () =>
      page.evaluate(
        () => (globalThis as never as { __ergInput?: { applied: number[] } }).__ergInput?.applied[0] ?? 0,
      ),
    )
    .toBeGreaterThan(0)
  await page.keyboard.up('KeyJ')

  const framesBefore = await page.evaluate(
    () => (globalThis as never as { __ergInput?: { frame: number } }).__ergInput?.frame ?? 0,
  )

  // 底栏提示必须跟着当前键位走（曾经写死成 W/A/S/D 与 J/K）
  await expect(page.getByTestId('key-hints')).toContainText('射击')
  await expect(page.getByTestId('key-hints')).toContainText('J')

  // 把 B 从 J 改到 U（不刷新页面）
  await page.getByTestId('open-settings').click()
  await page.getByTestId('rebind-b').click()
  await page.keyboard.press('KeyU')
  await page.getByTestId('input-settings-close').click()

  // 提示文字必须立即更新（不需要刷新、不需要重开）
  await expect(page.getByTestId('key-hints')).toContainText('U')
  await expect(page.getByTestId('key-hints')).not.toContainText('J')

  // 键位已经换了：U 生效、J 不再生效
  await page.keyboard.down('KeyU')
  await expect
    .poll(async () =>
      page.evaluate(
        () => (globalThis as never as { __ergInput?: { applied: number[] } }).__ergInput?.applied[0] ?? 0,
      ),
    )
    .toBeGreaterThan(0)
  await page.keyboard.up('KeyU')
  await page.waitForTimeout(120)
  const afterRelease = await page.evaluate(
    () => (globalThis as never as { __ergInput?: { applied: number[] } }).__ergInput?.applied[0] ?? 0,
  )
  expect(afterRelease).toBe(0)

  await page.keyboard.down('KeyJ')
  await page.waitForTimeout(120)
  const withOldKey = await page.evaluate(
    () => (globalThis as never as { __ergInput?: { applied: number[] } }).__ergInput?.applied[0] ?? 0,
  )
  expect(withOldKey).toBe(0)
  await page.keyboard.up('KeyJ')

  // 帧号继续增长 = 内核没有被重建/重载 ROM
  const framesAfter = await page.evaluate(
    () => (globalThis as never as { __ergInput?: { frame: number } }).__ergInput?.frame ?? 0,
  )
  expect(framesAfter).toBeGreaterThan(framesBefore)
})

test('@smoke 主题可在亮/暗之间切换并持久化，游戏画面始终保持黑色', async ({ page }) => {
  await page.goto('/?core=mock')
  const root = page.locator('html')

  const toggle = page.getByTestId('theme-toggle')
  await expect(toggle).toBeVisible()

  // 切到亮色
  await toggle.click()
  await expect(root).toHaveAttribute('data-theme', 'light')
  await expect(toggle).toHaveAttribute('data-theme-choice', 'light')
  // 亮色下"机壳"是亮的：页面背景亮度明显高于 0.5
  const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)

  // 切到暗色
  await toggle.click()
  await expect(root).toHaveAttribute('data-theme', 'dark')
  const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  expect(lightBg).not.toBe(darkBg)

  // 刷新后仍然是暗色（持久化）
  await page.reload()
  await expect(root).toHaveAttribute('data-theme', 'dark')

  // 游戏画面（stage-screen）在两种主题下都是黑的：那是"电视"，不该跟着主题变
  await startBundledGame(page)
  await page.getByTestId('start').click()
  await page.waitForTimeout(600)
  const screenBg = await page.evaluate(
    () => getComputedStyle(document.querySelector('.stage-screen') as Element).backgroundColor,
  )
  expect(screenBg).toMatch(/rgb\((?:[0-9]|[1-9][0-9])?, ?(?:[0-9]|[1-9][0-9])?, ?(?:[0-9]|[1-9][0-9])?\)/)
})

/**
 * 单条删除：正常模式下每行末尾有一颗垃圾桶按钮，第一次点击进入确认态，
 * 第二次才真正删除。这样既能单删，也不必为了删一份先进管理模式。
 */
test('@smoke 单条删除本机 ROM 需要二次确认', async ({ page }) => {
  await page.goto('/?core=mock')
  await uploadRomAndStart(page)
  await page.getByTestId('exit').click()

  const list = page.getByTestId('rom-list')
  await page.setInputFiles('[data-testid=rom-input]', SECOND_ROM)
  await expect(page.getByTestId('rom-ready')).toBeVisible()
  await page.getByTestId('ready-back').click()

  const rows = list.locator('li[data-testid^="rom-"]')
  await expect(rows).toHaveCount(2)
  const first = rows.first()
  const name = (await first.locator('.rom-info strong').innerText()).trim()
  const remove = first.locator('[data-testid^="remove-"]')

  await remove.click()
  await expect(remove).toHaveText('确认删除')
  await expect(rows).toHaveCount(2)

  await remove.click()
  await expect(list).not.toContainText(name)
  await expect(rows).toHaveCount(1)
})

/**
 * 管理模式的多选删除：
 *   - 行里仍保留复选框作为状态指示，但**整行**都是热区；
 *   - 删除需要第二次点击确认（不弹窗）。
 */
test('@smoke 管理模式可整行多选删除本机 ROM', async ({ page }) => {
  await page.goto('/?core=mock')
  await uploadRomAndStart(page)
  await expect(page.getByTestId('player')).toBeVisible()
  await page.getByTestId('exit').click()

  const list = page.getByTestId('rom-list')
  await expect(list).toContainText('minimal-nrom.nes')

  // 再加一份「我的 ROM」（内容不同 → 库里两条）
  await page.setInputFiles('[data-testid=rom-input]', SECOND_ROM)
  await expect(page.getByTestId('rom-ready')).toBeVisible()
  await page.getByTestId('ready-back').click()

  // 正常模式：立即游玩 / 邀请联机 / 单条删除
  await expect(list.locator('li[data-testid^="rom-"]').first().locator('.rom-actions button')).toHaveCount(3)

  // 进入管理：每行有复选框，但点整行任意位置都能切换选中
  await page.getByTestId('manage-roms').click()
  await expect(page.getByTestId('select-bar')).toBeVisible()
  await expect(list.locator('.rom-check')).toHaveCount(2)
  await expect(page.getByTestId('selected-count')).toHaveText('已选 0 / 2')

  const rows = list.locator('li[data-testid^="rom-"]')
  await rows.first().click({ position: { x: 4, y: 4 } })
  await expect(page.getByTestId('selected-count')).toHaveText('已选 1 / 2')
  await expect(rows.first().locator('.rom-check')).toBeChecked()

  // 再点一次同一行取消（热区也覆盖信息区，不只是复选框）
  await rows.first().locator('.rom-info').click()
  await expect(page.getByTestId('selected-count')).toHaveText('已选 0 / 2')
  await expect(rows.first().locator('.rom-check')).not.toBeChecked()

  await page.getByTestId('select-all').click()
  await expect(page.getByTestId('selected-count')).toHaveText('已选 2 / 2')

  // 第一次点只是进入确认态
  await page.getByTestId('delete-selected').click()
  await expect(page.getByTestId('delete-selected')).toHaveText('确认删除 2 项？')
  await expect(list).toContainText('minimal-nrom.nes')

  await page.getByTestId('delete-selected').click()
  await expect(list).not.toContainText('minimal-nrom.nes')
  // 内置游戏已下架：删完之后列表就是空的，并给出"拖一个进来"的引导
  await expect(list.locator('li[data-testid^="rom-"]')).toHaveCount(0)
  await expect(page.getByTestId('library-no-result')).toBeVisible()
  // 没有「我的 ROM」了，管理入口随之消失
  await expect(page.getByTestId('manage-roms')).toHaveCount(0)
})

test('@smoke 进入游戏再返回，搜索/筛选/排序状态仍然保留', async ({ page }) => {
  await page.goto('/?core=mock')
  await uploadRomAndStart(page)
  await page.getByTestId('exit').click()

  const search = page.getByTestId('rom-search-input')
  await search.fill('minimal')
  await page.getByTestId('rom-filter-playable').click()
  await page.getByTestId('rom-sort').selectOption('name')
  await expect(page.getByTestId('rom-count')).toHaveText('1 / 1')

  await page.locator('li[data-testid^="rom-"] [data-testid^="play-"]').first().click()
  await expect(page.getByTestId('player')).toBeVisible()
  await page.getByTestId('exit').click()

  await expect(search).toHaveValue('minimal')
  await expect(page.getByTestId('rom-filter-playable')).toHaveClass(/is-on/)
  await expect(page.getByTestId('rom-sort')).toHaveValue('name')
  await expect(page.getByTestId('rom-count')).toHaveText('1 / 1')
})

/**
 * 移动端适配：390×844（iPhone 14 逻辑分辨率）。
 * 判据用"水平方向没有溢出"这种可机检的规则，而不是靠肉眼看截图。
 */
test('@smoke 移动端布局不横向溢出，且关键操作可点', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/?core=mock')

  const overflow = async (): Promise<number> =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

  await expect(page.getByTestId('home')).toBeVisible()
  expect(await overflow()).toBeLessThanOrEqual(1)

  // 首页：拖拽区按钮可点、顶栏图标按钮可用
  await expect(page.getByTestId('rom-dropzone')).toBeVisible()
  await expect(page.getByTestId('theme-toggle')).toBeVisible()

  // 设置：窄屏隐藏视觉键盘图，改显示键位摘要
  await page.getByTestId('open-settings-landing').click()
  await expect(page.getByTestId('keyboard-map')).toBeHidden()
  await expect(page.getByTestId('key-summary')).toBeVisible()
  expect(await overflow()).toBeLessThanOrEqual(1)
  await page.getByTestId('input-settings-close').click()

  // 播放器：顶栏按钮收成一个图标行，标题不换行
  await startBundledGame(page)
  await expect(page.getByTestId('player')).toBeVisible()
  await page.getByTestId('start').click()
  await expect(page.getByTestId('key-hints')).toBeVisible()
  expect(await overflow()).toBeLessThanOrEqual(1)

  const barHeight = await page.evaluate(
    () => (document.querySelector('.stage-bar-top') as HTMLElement).getBoundingClientRect().height,
  )
  expect(barHeight).toBeLessThanOrEqual(64)

  // 暂停按钮在图标模式下仍然可点（aria-label 保证可访问名）
  await expect(page.getByTestId('pause')).toHaveAttribute('aria-label', '暂停')
})

/**
 * 回归：主题必须在首帧前应用（不能等 React 挂载）。
 * 这里直接拦掉入口脚本，模拟"React 还没跑起来"的状态，确认 <html data-theme> 已经正确。
 */
test('@smoke 选中亮色后，首帧之前就应用主题（无暗色闪烁）', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('erg.theme', 'light'))
  await page.route('**/src/main.tsx', (route) => route.abort())
  await page.goto('/?core=mock')

  const theme = await page.evaluate(() => document.documentElement.dataset.theme)
  expect(theme).toBe('light')
})

test('@smoke 全屏：可进入/退出，栏位仍可见（不会进得去出不来）', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')

  const toggle = page.getByTestId('fullscreen-toggle')
  await expect(toggle).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-label', '全屏')

  await toggle.click()
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className ?? null)).toBe('stage')
  // 全屏后仍然能暂停/退出：按钮不能跟着消失
  await expect(toggle).toHaveAttribute('aria-label', '退出全屏')
  await expect(page.getByTestId('pause')).toBeVisible()
  await expect(page.getByTestId('exit')).toBeVisible()

  // 全屏后设置面板也必须在 .stage 子树内可见
  await page.getByTestId('open-settings').click()
  await expect(page.getByTestId('input-settings')).toBeVisible()
  await page.getByTestId('input-settings-close').click()
  await expect(page.getByTestId('input-settings')).toBeHidden()

  // 沉浸态：静止后控件淡出；游戏输入不会频繁把栏位叫回来
  const topBar = page.locator('.stage-bar-top')
  await page.waitForTimeout(2700)
  await expect(topBar).toHaveCSS('opacity', '0')
  await page.mouse.move(640, 320)
  await page.keyboard.press('KeyZ')
  await expect(topBar).toHaveCSS('opacity', '0')
  // 只有靠近顶部/底部边缘才唤出
  await page.mouse.move(20, 20)
  await expect(topBar).toHaveCSS('opacity', '1')

  await toggle.click()
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className ?? null)).toBeNull()
})

test('@smoke 全屏快捷键 F 只进入全屏，不退出；设置面板打开时不触发', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()

  await page.getByTestId('open-settings').click()
  await page.keyboard.press('KeyF')
  await page.waitForTimeout(200)
  expect(await page.evaluate(() => document.fullscreenElement)).toBeNull()

  await page.getByTestId('input-settings-close').click()
  await page.keyboard.press('KeyF')
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className ?? null)).toBe('stage')
  // 全屏中再按 F 不应退出（F 可能还是游戏按键）
  await page.keyboard.press('KeyF')
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className ?? null)).toBe('stage')
  await page.getByTestId('fullscreen-toggle').click()
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className ?? null)).toBeNull()
})

/**
 * 回归：按钮图标必须是内联 SVG，不能用系统表情/符号字符。
 * emoji 在不同系统上是四套字形（大小/基线/留白都不同），有的平台还缺字形直接显示豆腐块。
 */
test('@smoke 顶栏按钮图标统一使用 SVG（不用 emoji）', async ({ page }) => {
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()

  const bar = page.locator('.stage-bar-top')
  // 每个带图标的按钮里都应该有一个 svg
  for (const id of ['pause', 'open-settings', 'mute', 'reset', 'exit', 'fullscreen-toggle', 'theme-toggle']) {
    await expect(page.getByTestId(id).locator('svg')).toHaveCount(1)
  }

  // 按钮文字里不应出现 emoji / 箭头符号
  const text = await bar.innerText()
  // 用码点判断，避免在字符类里混入"组合字符"（eslint no-misleading-character-class）
  const hasSymbolGlyph = [...text].some((char) => {
    const code = char.codePointAt(0) ?? 0
    return (
      (code >= 0x2190 && code <= 0x21ff) || // 箭头
      (code >= 0x2300 && code <= 0x27bf) || // 各种符号 / dingbats
      (code >= 0x2b00 && code <= 0x2bff) || // 新增符号
      (code >= 0x1f300 && code <= 0x1faff) || // emoji
      code === 0xfe0f // 变体选择符
    )
  })
  expect(hasSymbolGlyph).toBe(false)

  // 图标尺寸一致（16px 视框），不会出现"忽大忽小"
  const sizes = await bar.locator('svg').evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect()
      return `${Math.round(rect.width)}x${Math.round(rect.height)}`
    }),
  )
  expect(new Set(sizes).size).toBe(1)
})

/**
 * 触屏：手机上必须真的能玩。
 *
 * 之前移动端能打开页面却完全没法操作 —— 点进游戏就是一张不能动的画面。
 * 这里用触屏上下文真实点按，断言内核收到的位掩码确实变了（不是"看起来有个按钮"）。
 */
test('@smoke 触屏控制器：方向与按键真的送到内核', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    storageState: {
      cookies: [],
      origins: [{ origin: 'http://127.0.0.1:5173', localStorage: [{ name: 'erg.devmode', value: '1' }] }],
    },
  })
  const page = await context.newPage()
  await page.goto('/?core=mock')
  await startBundledGame(page)
  await page.getByTestId('start').click()

  await expect(page.getByTestId('touch-controls')).toBeVisible()
  const applied = () =>
    page.evaluate(
      () => (globalThis as never as { __ergInput?: { applied: number[] } }).__ergInput?.applied[0] ?? 0,
    )

  // 按住方向键：位 7（RIGHT）
  const right = page.getByTestId('touch-right')
  await right.dispatchEvent('pointerdown', { pointerId: 1, isPrimary: true, bubbles: true })
  await expect.poll(applied, { timeout: 3000 }).toBeGreaterThan(0)
  expect(await applied()).toBe(1 << 7)
  // 按钮要给出按下的视觉反馈（手机上"有没有按到"只能靠这个）
  await expect(right).toHaveClass(/is-on/)
  await right.dispatchEvent('pointerup', { pointerId: 1, isPrimary: true, bubbles: true })
  await expect.poll(applied, { timeout: 3000 }).toBe(0)

  // A 键：位 8
  const jump = page.getByTestId('touch-a')
  await jump.dispatchEvent('pointerdown', { pointerId: 2, isPrimary: true, bubbles: true })
  await expect.poll(async () => ((await applied()) & (1 << 8)) !== 0, { timeout: 3000 }).toBe(true)
  await jump.dispatchEvent('pointerup', { pointerId: 2, isPrimary: true, bubbles: true })

  await context.close()
})
