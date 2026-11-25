# fixtures/

存放**开源/自由许可**的测试 ROM，供 CI 与本地测试使用。

## 允许
- `240p Test Suite`（NES 版，开源）
- `nestest.nes`（公开测试 ROM）
- 自建的最小 mapper 测试 ROM（脚本生成）

## 禁止
- 任何商业游戏 ROM（含魂斗罗）
- 任何 ROM 的 base64 / 分片 / 校验清单

## 私有 ROM

魂斗罗等私有 ROM 通过环境变量注入，不落盘到仓库：

```bash
ROM_CONTRA=/abs/path/contra.nes pnpm test
```

## 目录约定

```
fixtures/
├── open/          # 入库，开源许可
└── private/       # gitignore，仅本地
```
