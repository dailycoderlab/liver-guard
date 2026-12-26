// Extracts the section for a release tag from CHANGELOG.md so GitHub Releases
// (and the in-app updater dialog) show the curated release notes instead of raw commits.
//
//   node scripts/ci/extract-changelog.mjs v0.3.0 --output release-notes.md
//
// Exits 0 when a non-empty section is found and written, or 1 when absent so the
// workflow can fall back to GitHub's `--generate-notes`.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Return the trimmed markdown body under `## [vX.Y.Z] ...` or `## vX.Y.Z ...`
 * (also accepts `X.Y.Z` without the leading `v`), or `null` when not found / empty.
 */
export function extractChangelogSection(markdown, tag) {
  if (!tag) return null;
  const bare = tag.startsWith('v') ? tag.slice(1) : tag;
  const heading = new RegExp(
    `^##\\s+\\[?v?${escapeRegex(bare)}\\]?(?:\\s|$)`,
  );

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (heading.test(lines[i])) {
      start = i + 1;
      break;
    }
  }
  if (start === -1) return null;

  let end = lines.length;
  for (let i = start; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) {
      end = i;
      break;
    }
  }

  const body = lines.slice(start, end).join('\n').trim();
  return body.length > 0 ? `${body}\n` : null;
}

function main() {
  const args = process.argv.slice(2);
  let tag = '';
  let changelogPath = 'CHANGELOG.md';
  let outputPath = '';

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--changelog' && args[i + 1]) {
      changelogPath = args[++i];
    } else if (args[i] === '--output' && args[i + 1]) {
      outputPath = args[++i];
    } else if (!args[i].startsWith('-') && !tag) {
      tag = args[i];
    }
  }

  if (!tag) {
    console.error('Usage: node scripts/ci/extract-changelog.mjs <tag> [--changelog CHANGELOG.md] [--output file]');
    process.exit(1);
  }
  if (!existsSync(changelogPath)) {
    console.error(`Changelog file not found: ${changelogPath}`);
    process.exit(1);
  }

  const section = extractChangelogSection(readFileSync(changelogPath, 'utf8'), tag);
  if (!section) {
    console.error(`No non-empty section for ${tag} in ${changelogPath}`);
    process.exit(1);
  }

  if (outputPath) {
    writeFileSync(outputPath, section, 'utf8');
  } else {
    process.stdout.write(section);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
