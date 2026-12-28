# 脚本广场（Script Hub v1）设计文档

> 本文档记录 LiverGuard 脚本广场 v1 的架构、后端接口契约、本地来源追踪以及同源自动更新与冲突保护策略。

---

## 1. 目标与边界

- **核心闭环**：发现脚本 → 预览只读流程图与模板缩略图 → 一键导入 → 跟随广场版本自动更新（可选）→ 登录用户发布/更新自己的广场脚本。
- **Local-First**：断网或不登录时，本地编辑、运行、导出 100% 不受影响；浏览和导入广场脚本无需登录，发布/更新/下架需要登录账号。
- **跨端一致**：脚本本身平台无关，广场列表不做操作系统过滤，仅支持关键词搜索与标签筛选；录制分辨率提示在详情页展示供参考。
- **v1 不做**：审核流（当前不开放注册，登录用户可控）、点赞/评论/评分、第三方多源订阅。

---

## 2. 数据库设计（`liver-guard-server` / MySQL 8）

复用已有的 `users` 与 `assets`（SHA-256 去重、R2 存储）表，新增 `hub_scripts` 表：

```sql
CREATE TABLE IF NOT EXISTS hub_scripts (
    id              CHAR(19)        NOT NULL COMMENT '主键 ID（雪花算法，固定 19 位纯数字字符串）',
    user_id         CHAR(19)        NOT NULL COMMENT '作者用户 ID（关联 users.id）',
    title           VARCHAR(120)    NOT NULL COMMENT '脚本标题',
    description     VARCHAR(1000)   NOT NULL DEFAULT '' COMMENT '脚本简介与使用说明',
    tags            JSON            NOT NULL COMMENT '标签数组（JSON 字符串数组）',
    version         INT UNSIGNED    NOT NULL DEFAULT 1 COMMENT '当前版本号（从 1 开始，每次发布更新递增）',
    changelog       VARCHAR(1000)   NOT NULL DEFAULT '' COMMENT '最近一次版本更新说明',
    ir_version      INT             NOT NULL COMMENT '脚本 IR 协议版本号',
    ir              LONGTEXT        NOT NULL COMMENT '完整脚本 IrDoc JSON 内容',
    asset_ids       JSON            NOT NULL COMMENT '引用的模板素材 ID 列表（关联 assets.id，JSON 字符串数组）',
    node_count      INT             NOT NULL DEFAULT 0 COMMENT '节点数量',
    target_count    INT             NOT NULL DEFAULT 0 COMMENT '目标数量',
    resolution_hint VARCHAR(64)     NOT NULL DEFAULT '' COMMENT '录制分辨率与缩放提示（仅参考）',
    download_count  BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '被导入/更新次数',
    deleted_at      DATETIME(3)     NULL COMMENT '软删除时间（UTC，NULL 表示已上架）',
    created_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '首次发布时间（UTC）',
    updated_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '最近更新时间（UTC）',
    PRIMARY KEY (id),
    KEY idx_hub_scripts_user (user_id, deleted_at, updated_at),
    KEY idx_hub_scripts_updated (deleted_at, updated_at),
    KEY idx_hub_scripts_downloads (deleted_at, download_count)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='脚本广场记录表';
```

---

## 3. 服务端 HTTP API 契约（`/api/hub`）

素材上传完全复用现有的 `POST /api/v1/assets/check` 与 `PUT /api/v1/assets/{sha256}`。

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/hub/scripts` | 公开 | 分页列表。查询参数：`q`（标题/简介/标签模糊匹配）、`tag`（精确标签）、`sort`（`updated` \| `popular`，默认 `updated`）、`page`（从 1 开始）、`pageSize`（默认 20，最大 50）。返回 `{ items, total, page, pageSize, tags }`，其中 `tags` 为广场常用标签列表。 |
| `GET /api/hub/scripts/{id}` | 公开 | 获取广场脚本完整详情（含 `ir`、作者昵称/头像、`version`、`changelog`、`assets: [{ sha256, url, sizeBytes, width, height }]`）。带 `?mode=import` 时递增 `download_count`。 |
| `POST /api/hub/versions/check` | 公开 | 批量查询最新版本号。请求 `{ ids: string[] }`（最多 100 个），返回 `{ items: [{ id, version, title, changelog, irVersion, updatedAt }] }`（已下架的 ID 不出现在返回列表中）。 |
| `GET /api/hub/mine` | 需登录 | 获取当前登录用户发布到广场的脚本列表（便于发布新版本或下架）。 |
| `POST /api/hub/scripts` | 需登录 | 发布新脚本到广场（初始 `version = 1`）。请求体：`{ title, description, tags, resolutionHint, irVersion, ir, assetHashes, nodeCount, targetCount }`。 |
| `PUT /api/hub/scripts/{id}` | 需登录（仅作者） | 发布新版本（`version = version + 1`），可更新标题、简介、标签、分辨率提示、`changelog`、`ir` 及素材引用。 |
| `DELETE /api/hub/scripts/{id}` | 需登录（仅作者） | 软删除（从广场下架）。已导入到本地的脚本不受影响。 |

---

## 4. 本地来源追踪与同源自动更新策略

### 4.1 本地脚本元信息扩展（`crates/liverguard-store`）

在 `scripts/<id>.json` 的 `ScriptRecord` 中新增可选字段 `origin`（不影响 `IrDoc`，导出 `ScriptBundle` 时不携带）：

```json
{
  "id": "...",
  "name": "契灵自动刷本",
  "ir": { "...": "..." },
  "origin": {
    "source": "hub",
    "hubId": "1901234567890123456",
    "version": 1,
    "autoUpdate": true,
    "baseHash": "<导入/上次同步时 IrDoc 规范化 JSON 的 SHA-256>",
    "ignoredVersion": null
  }
}
```

- `ScriptSummary`（脚本列表项）同步携带 `origin` 与 `locallyModified: bool`（由 `sha256(current_ir) != origin.base_hash` 计算），供前端展示来源徽标、自动更新开关与待更新提示。
- 向后兼容：旧脚本文件没有 `origin` 字段时反序列化为 `None`，行为完全不变。

### 4.2 冲突保护与更新状态机

当检测到 `remote.version > origin.version`（且 `remote.irVersion == 当前客户端 IR_VERSION`）：

| 本地状态 | `autoUpdate` | 行为 |
| --- | --- | --- |
| **未修改**（`currentHash == baseHash`） | `true` | 应用启动或手动检查更新时，若该脚本未在运行，**静默拉取最新 IR 与缺失 PNG 覆盖落盘**，更新 `origin.version` 与 `baseHash`，弹出轻提示 `已自动更新脚本「xxx」至 vN`；若正好在编辑器中打开则同步刷新画布。 |
| **未修改** | `false` | 不自动覆盖；在脚本列表展示「有更新 vN」提示，用户点击后可一键更新。 |
| **已手动修改**（`currentHash != baseHash`） | `true` 或 `false` | **绝不静默覆盖**！若 `remote.version != origin.ignoredVersion`，在脚本列表展示「有更新 vN（本地已修改）」徽标，点击弹窗提供三个选项：<br>1. **覆盖本地**（放弃本地修改，升级到 `vN` 并刷新 `baseHash`）<br>2. **另存为新脚本**（保留原脚本，将 `vN` 导入为新脚本）<br>3. **忽略此版本**（记录 `ignoredVersion = vN`，直到有更新版本再提示） |

- **运行中保护**：任何脚本正在运行（`runStatus !== 'idle'`）时，不触发自动覆盖，避免运行期间切换图结构。

---

## 5. 客户端 UI 交互要点

1. **顶栏视图切换**：在顶栏增加轻量的 `画布` / `广场` 分段切换按钮；切换到 `广场` 时主区域展示脚本广场视图（支持随时切回画布，不丢失编辑状态）。
2. **广场列表与详情**：
   - 顶部提供搜索框、排序切换（最新更新 / 最多导入）、标签筛选条及刷新按钮。
   - 点击任意脚本卡片进入详情视图：展示作者、版本、`changelog`、录制分辨率提示、**只读流程图预览**（复用 `@xyflow/react` + 节点渲染组件，关闭编辑与拖拽）以及**模板目标缩略图网格**（使用详情返回的签名图片 URL 展示）。
   - 导入按钮旁提供勾选框「导入后跟随广场自动更新」（默认勾选）。
3. **发布与更新版本**：
   - 在左侧脚本列表中，每个脚本新增「发布到广场」入口（复用模板隐私检查缩略图确认）：支持「作为新脚本发布」或「更新我已发布的某个广场脚本（填写本次更新说明，版本号自动 +1）」。
   - 在广场页提供「我的发布」筛选/管理，支持查看自己发布的脚本、发布新版本或下架。
4. **本地脚本更新提醒**：
   - 左侧脚本列表中，对来自广场的脚本展示版本号徽标、自动更新开关，有可用更新时展示高亮更新按钮，点击弹出更新对比/冲突处理弹窗。
