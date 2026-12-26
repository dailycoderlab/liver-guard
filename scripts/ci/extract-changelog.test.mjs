import assert from 'node:assert/strict';
import test from 'node:test';
import { extractChangelogSection } from './extract-changelog.mjs';

const SAMPLE = `# 更新日志

## [Unreleased]

- 尚未发布的内容

## [v0.3.0] - 2026-12-26

### ✨ 新功能
- 新增脚本在线分享与账号登录。

### 🛠 优化与修复
- 界面细节优化。

## [v0.2.1] - 2026-11-11

- 修复打包问题。
`;

test('extracts a middle version section with brackets and date', () => {
  const body = extractChangelogSection(SAMPLE, 'v0.3.0');
  assert.equal(
    body,
    '### ✨ 新功能\n- 新增脚本在线分享与账号登录。\n\n### 🛠 优化与修复\n- 界面细节优化。\n',
  );
});

test('extracts the last version section until EOF', () => {
  const body = extractChangelogSection(SAMPLE, 'v0.2.1');
  assert.equal(body, '- 修复打包问题。\n');
});

test('matches headings without leading v or brackets', () => {
  const md = '# Changelog\n\n## 1.2.3 - 2026-01-01\n\n- Hello\n';
  assert.equal(extractChangelogSection(md, 'v1.2.3'), '- Hello\n');
});

test('returns null when version is missing or empty', () => {
  assert.equal(extractChangelogSection(SAMPLE, 'v9.9.9'), null);
  assert.equal(extractChangelogSection('## [v0.4.0]\n\n## [v0.3.0]\n- ok\n', 'v0.4.0'), null);
});
