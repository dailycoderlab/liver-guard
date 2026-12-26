# Phase 1：脚本一键分享与 Casdoor 登录协议契约

本文档是客户端（`liver-guard`）与后端服务（`liver-guard-server`）之间的唯一接口契约。

## 基本约定

- **API 基础域名**：通过环境变量 `LIVERGUARD_API_BASE_URL` 配置；本地开发默认 `http://127.0.0.1:8080`，正式发布由 GitHub Actions Repository Variable `LIVERGUARD_API_BASE_URL` 在编译期注入。
- **素材 CDN 域名**：Cloudflare R2 绑定公开自定义域名，对象路径固定为 `assets/{sha256}.png`，下载直连 CDN，响应头带 `Cache-Control: public, max-age=31536000, immutable`。
- **鉴权规则**：
  - 需登录接口携带请求头：`Authorization: Bearer <token>`；
  - 会话令牌由服务端签发并存于 Redis，默认 **3 天（72 小时）滑动有效期**（每次访问受保护接口自动续期）；
  - **公开接口（无需登录）**：健康检查、登录流程接口、`GET /api/v1/shares/{code}`（预览/导入）、`GET /s/{code}` 短链落地页、R2 CDN 素材下载；
  - **受保护接口（必须登录）**：`/api/v1/auth/me`、`/api/v1/auth/logout`、`/api/v1/assets/**`、`POST /api/v1/shares`、`GET /api/v1/shares/mine`、`DELETE /api/v1/shares/{code}`。
- **时间格式**：统一使用 UTC ISO-8601（例如 `2026-12-26T12:00:00Z`）。
- **分享码格式**：8 位大写字母与数字（字符集 `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`，剔除 `0/O/1/I`）。
- **错误响应格式**：
  ```json
  { "error": "ERROR_CODE", "message": "人类可读的错误说明" }
  ```

---

## 一、认证接口（Casdoor OAuth2/OIDC BFF 模式）

### 1. 创建桌面端登录会话（公开）
- `POST /api/v1/auth/login-session`
- **200 OK**：
  ```json
  {
    "sessionId": "48位随机十六进制",
    "loginUrl": "https://api.example.com/api/v1/auth/authorize?sessionId=...",
    "expiresInSeconds": 300
  }
  ```

### 2. 跳转 Casdoor 授权页（公开，浏览器访问）
- `GET /api/v1/auth/authorize?sessionId=<sessionId>`
- **302 Found** → 跳转至 `{CASDOOR_ENDPOINT}/login/oauth/authorize`

### 3. Casdoor 回调（公开，浏览器访问）
- `GET /api/v1/auth/callback?code=...&state=<sessionId>`
- 后端换取 Casdoor Token → 调用 `/api/userinfo` → upsert `users` 表 → 签发会话 Token 写入登录会话 → 返回「登录成功，可关闭页面」HTML。

### 4. 轮询登录结果（公开，桌面端调用）
- `GET /api/v1/auth/login-session/{sessionId}`
- **200 OK**：
  - 等待中：`{ "status": "PENDING", "token": null, "user": null }`
  - 成功（一次性消费，读取后服务端立即删除会话）：
    ```json
    {
      "status": "SUCCESS",
      "token": "64位随机十六进制会话令牌",
      "user": {
        "id": "19位雪花ID字符串",
        "username": "sky",
        "displayName": "Sky",
        "avatarUrl": "https://...",
        "email": "sky@example.com"
      }
    }
    ```
  - 过期：`{ "status": "EXPIRED", "token": null, "user": null }`

### 5. 获取当前用户信息（需登录）
- `GET /api/v1/auth/me`
- **200 OK**：返回 `UserProfile` 对象；Token 失效返回 `401 UNAUTHORIZED`。

### 6. 退出登录（需登录）
- `POST /api/v1/auth/logout`
- **204 No Content**：立即删除 Redis 中的会话令牌。

---

## 二、素材与分享接口

### 1. 健康检查（公开）
- `GET /api/v1/health` → `200 OK` `{ "status": "ok" }`

### 2. 批量检查素材是否已存在（需登录）
- `POST /api/v1/assets/check`
- 请求：`{ "hashes": ["<64hex>", ...] }`（最多 100 个）
- 响应：`{ "missing": ["<64hex>", ...] }`

### 3. 上传单张缺失素材（需登录）
- `PUT /api/v1/assets/{sha256}`（`Content-Type: image/png`，单张 ≤ 2 MB）
- 服务端校验 PNG 魔数、解码宽高、实际 SHA-256 一致性后写入 R2。
- **201 Created / 200 OK**：`{ "sha256", "sizeBytes", "width", "height", "url" }`

### 4. 创建分享（需登录）
- `POST /api/v1/shares`
- 请求体：`{ title, description, tags, osHint, resolutionHint, expireDays, irVersion, nodeCount, targetCount, ir, assetHashes }`
- **201 Created**：
  ```json
  {
    "code": "8F3K9A2B",
    "shareUrl": "https://api.example.com/s/8F3K9A2B",
    "deepLink": "liverguard://import/8F3K9A2B",
    "expiresAt": "2027-01-25T11:30:00Z"
  }
  ```

### 5. 获取我的分享列表（需登录）
- `GET /api/v1/shares/mine`
- **200 OK**：按创建时间倒序返回当前登录用户的所有未删除分享数组：
  ```json
  [
    {
      "code": "8F3K9A2B",
      "title": "日常签到",
      "description": "",
      "tags": ["日常"],
      "irVersion": 3,
      "nodeCount": 12,
      "targetCount": 4,
      "downloadCount": 5,
      "shareUrl": "https://api.example.com/s/8F3K9A2B",
      "deepLink": "liverguard://import/8F3K9A2B",
      "createdAt": "2026-12-26T11:30:00Z",
      "expiresAt": "2027-01-25T11:30:00Z",
      "expired": false
    }
  ]
  ```

### 6. 获取分享详情（公开，预览 / 导入）
- `GET /api/v1/shares/{code}?mode=preview|import`
- 仅 `mode=import` 时累加 `downloadCount`。

### 7. 撤回 / 删除分享（需登录，校验分享者归属）
- `DELETE /api/v1/shares/{code}`
- **204 No Content**：删除成功；非本人发布返回 `403 FORBIDDEN`。

### 8. 浏览器短链落地页（公开）
- `GET /s/{code}`
