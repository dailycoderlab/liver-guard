# LiverGuard（护肝）

> 挂机护肝不费心

LiverGuard（中文名「护肝」）是一款纯本地的跨平台桌面自动化工具。通过可视化**节点画布**编排自动化流程，基于 **OpenCV** 在本机截图并进行模板匹配，驱动系统完成点击、长按、滑动与按键操作。

脚本、模板素材与运行记录全部保存在本机，无需账号，不依赖云端服务。基于 **Tauri 2 + React + Rust** 构建，macOS 与 Windows 共用同一套核心引擎。

## 核心功能

- **可视化节点编排**：基于画布拖拽节点与连线，支持条件分支、循环、重试、等待画面变化、变量判断及自动布局整理。
- **实时画面取样**：支持指定屏幕或单个窗口实时预览，冻结画面后可自动识别控件或手动框选生成模板目标，也支持直接上传截图制作模板。
- **无侵入探测与日志**：支持「探测」模式（只定位不点击）快速验证模板匹配效果；运行时节点实时高亮，并记录每步匹配得分与 JSONL 运行日志。
- **拟人化操作与循环保护**：支持单次运行与多轮循环执行，内置停滞保护与访问上限；点击、长按、滑动可选开启拟人化轨迹与落点分布。
- **运行通知与脚本导入导出**：支持配置钉钉、企业微信、飞书及通用 Webhook 接收失败告警与循环完成通知；脚本与内嵌模板图片可打包为单个 `*.liverguard.json` 文件分享迁移。
- **后台托盘与系统通知**：支持常驻系统托盘查看运行轮次与停止脚本，可在「设置 → 后台运行」中配置运行时自动隐藏与关闭窗口隐藏到托盘；默认开启运行结束系统横幅通知及挂机期间防休眠与防 App Nap。
- **桌面端与 CLI 共用核心**：同时提供桌面应用（支持应用内检查更新）与 `liverguard` 命令行工具。

## 实现原理

LiverGuard 采用「前端画布 + Tauri 壳层 + Rust 平台无关核心 + 平台原生驱动」的分层架构（详细设计见 [DESIGN.md](DESIGN.md)）：

```text
React 19 + @xyflow/react（画布编辑 / 实时画面 / 运行状态）
        │  Tauri invoke / Channel
Tauri 2 外壳（命令转发 / 画面流线程 / 运行线程）
        │
Rust 核心（平台无关）
  ├── liverguard-ir      脚本 IR v3 模型、校验与 JSON Schema（生成前端 TS 类型）
  ├── liverguard-vision  OpenCV 模板匹配、多尺度匹配、颜色校验与模板裁剪
  ├── liverguard-engine  Driver 抽象、图解释器、拟人轨迹规划、停滞保护
  ├── liverguard-store   ~/.liverguard 本地原子存储（脚本 / 素材 / 日志 / 设置）
  └── liverguard-notify  失败告警与循环完成 Webhook 通知
        │
平台驱动
  ├── macOS   ScreenCaptureKit 截图 + CGEvent 输入 + 系统权限检查
  └── Windows Windows Graphics Capture 截图 + SendInput 输入
```

- **脚本模型（IR v3）**：每个脚本是一张有向图，由 `liverguard-ir` 定义结构并导出 JSON Schema 自动生成前端 TypeScript 类型，保证前后端定义一致。
- **图像匹配**：截图与模板归一化到统一宽度后，依次执行模板匹配 / 多尺度匹配与 RGB 颜色校验；低于设定阈值的匹配视作未找到，避免误点。
- **图解释与输入**：解释器沿节点输出口推进执行，通过平台无关的 `Driver` trait 调用系统能力；开启拟人模式时，引擎按贝塞尔曲线、最小加加速度速度曲线与正态落点生成指针事件序列。
- **本地存储**：所有数据默认存放在 `~/.liverguard/`（可通过 `LIVERGUARD_HOME` 覆盖），模板图片按内容 SHA-256 去重保存。

## 项目结构

| 路径 | 说明 |
| --- | --- |
| `crates/liverguard-ir` | 脚本 IR v3 数据模型、校验与 JSON Schema |
| `crates/liverguard-vision` | OpenCV 模板匹配、多尺度识别与模板裁剪 |
| `crates/liverguard-engine` | `Driver` 抽象、图解释器与拟人输入规划 |
| `crates/liverguard-store` | 本地脚本、素材、运行记录与设置存储 |
| `crates/liverguard-notify` | Webhook 通知发送（钉钉 / 企业微信 / 飞书 / 通用） |
| `crates/liverguard-driver-mac` | macOS 截图、输入、窗口与权限驱动 |
| `crates/liverguard-driver-win` | Windows 截图、输入与窗口驱动 |
| `crates/liverguard-cli` | 命令行工具 `liverguard` |
| `apps/desktop/src-tauri` | Tauri 2 桌面应用外壳 |
| `apps/desktop/web` | 前端画布编辑器（React 19、`@xyflow/react`、Zustand、Tailwind 4） |

## 快速开始

### 环境依赖

- Rust 1.88+
- Node 20+ 与 pnpm
- OpenCV 4.x 与 libclang（可通过 `scripts/ci/build-opencv.sh <安装目录>` 构建最小静态 OpenCV）

### 本地开发

```sh
# 1. 安装前端依赖并生成 IR 类型
cd apps/desktop/web
pnpm install
pnpm gen:types

# 2. 启动桌面应用（需在 apps/desktop 目录下运行）
cd ..
./web/node_modules/.bin/tauri dev
```

仅调试界面时，可在 `apps/desktop/web` 下运行 `pnpm dev` 使用内置模拟后端在浏览器预览（不会真实截图或点击）。macOS / Linux 也支持根目录 `Makefile` 快捷命令：`make dev-web`、`make dev-desktop`、`make check`、`make fmt`。

### 自动化测试页

项目内置了一个零依赖的单页自动化测试页（`apps/desktop/web/public/playground.html`），包含三步循环流程（点击 / 等待切换 / 领取）、长按、输入回车与滑动轨道，方便安全验证单窗口与多窗口并发自动化：

- **开发模式下通过本地服务打开**（启动 `tauri dev` 或 `pnpm dev` 后）：
  - `http://127.0.0.1:1420/playground.html?name=窗口1`
  - 测试多窗口并发时，可再开独立浏览器窗口访问 `http://127.0.0.1:1420/playground.html?name=窗口2`（`name` 参数会同步更新窗口标题，也可在页面左上角直接修改）。
- **直接打开本地文件**（无需启动开发服务）：
  - `open apps/desktop/web/public/playground.html`（macOS）或用浏览器直接打开该 HTML 文件。

### 命令行使用

```sh
cargo run -p liverguard-cli -- doctor                 # 检查权限、截图与坐标
cargo run -p liverguard-cli -- windows                # 列出可选窗口
cargo run -p liverguard-cli -- probe --script <id>    # 只匹配定位，不点击
cargo run -p liverguard-cli -- run   --script <id>    # 运行脚本（支持 --repeat N、--window <名称>）
cargo run -p liverguard-cli -- export --script <id> --out script.liverguard.json
cargo run -p liverguard-cli -- import script.liverguard.json
```

### 测试与打包

```sh
# 运行测试
cargo test --workspace
cd apps/desktop/web && pnpm typecheck && pnpm test

# 打包桌面端（需在对应目标平台上执行）
cd apps/desktop
./web/node_modules/.bin/tauri build --bundles app     # macOS（本地调试签名可用 scripts/mac-dev-build.sh）
```

## 系统权限与说明

- **macOS**：需要授予「屏幕录制」与「辅助功能」权限；授予屏幕录制后需重启应用生效。
- **Windows**：需要 Windows 10 1803+；若目标程序以管理员身份运行，LiverGuard 也需以管理员身份运行。
- **合规提示**：请勿在存在反作弊机制或禁止自动化条款的应用中使用本工具。
