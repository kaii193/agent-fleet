#!/usr/bin/env node
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const NON_BUSINESS_TITLE_TYPES = new Set(['test', 'docs', 'chore', 'ci', 'build', 'style', 'refactor', 'perf', 'revert']);

const NON_BUSINESS_PATHS = [
  /(^|\/)(__tests__|__test__|test|tests|e2e|fixtures|__mocks__)\//,
  /[-.](e2e)\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /_test\.(go|py)$/,
  /(^|\/)test_[^/]+\.py$/,
  /\.(md|mdx|txt)$/i,
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|go\.sum|poetry\.lock|uv\.lock)$/,
  /^\.github\//,
  /^\.vscode\//,
  /^\.claude\//,
  /(^|\/)deploy\//,
  /(^|\/)docker[^/]*\//,
  /(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml)$/,
  /\.(css|scss|sass|less)$/,
  /\.(png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf)$/i,
  /(^|\/)\.(gitignore|editorconfig|prettierrc[^/]*|eslintrc[^/]*)$/,
  /^_gf-output\//,
];

const ASK_ABOVE_FILES = 30;
const ASK_ABOVE_LINES = 1500;
const SHARED_FILE_OWNERS = 3;

function parseArgs(argv) {
  const args = { brdDir: null, title: '', diffStat: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--brd-dir') args.brdDir = value;
    if (flag === '--title') args.title = value ?? '';
    if (flag === '--numstat') args.diffStat = value;
    if (flag.startsWith('--')) i += 1;
  }
  if (!args.brdDir) throw new Error('missing --brd-dir <gofind-brd>/<project>');
  if (!args.diffStat) throw new Error('missing --numstat <file from git diff --numstat, or - for stdin>');
  return args;
}

function readNumstat(source) {
  const text = source === '-' ? readFileSync(0, 'utf8') : readFileSync(source, 'utf8');
  return text
    .split(/\r?\n/)
    .map((line) => line.split('\t'))
    .filter((parts) => parts.length >= 3)
    .map(([added, deleted, path]) => ({
      path: path.replace(/\\/g, '/'),
      lines: (Number(added) || 0) + (Number(deleted) || 0),
    }));
}

function titleType(title) {
  const match = title.match(/^(\w+)(?:\([^)]*\))?!?:/);
  return match ? match[1].toLowerCase() : null;
}

function isNonBusiness(path) {
  return NON_BUSINESS_PATHS.some((pattern) => pattern.test(path));
}

function codeRefsOf(markdown) {
  const front = markdown.replace(/^﻿/, '').replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/);
  if (!front) return [];
  const lines = front[1].split('\n');
  const start = lines.findIndex((line) => /^code_refs:/.test(line));
  if (start === -1) return [];
  const refs = [];
  for (const line of lines.slice(start + 1)) {
    const item = line.match(/^\s+-\s+["']?([^"'#]+?)["']?\s*$/);
    if (!item) break;
    refs.push(item[1].replace(/:\d.*$/, '').trim());
  }
  return refs;
}

function loadBrds(brdDir) {
  const dir = join(brdDir, 'brd');
  if (!existsSync(dir)) throw new Error(`no brd folder at ${dir}`);
  return readdirSync(dir)
    .filter((name) => /^[A-Z]+-\d{3}.*\.md$/.test(name))
    .map((name) => ({
      id: name.match(/^([A-Z]+-\d{3})/)[1],
      file: `brd/${name}`,
      refs: codeRefsOf(readFileSync(join(dir, name), 'utf8')),
    }));
}

function refCovers(ref, path) {
  if (ref.endsWith('/')) return path.startsWith(ref);
  return path === ref || path.startsWith(`${ref}/`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const type = titleType(args.title);
  const files = readNumstat(args.diffStat);

  if (type && NON_BUSINESS_TITLE_TYPES.has(type)) {
    console.log(JSON.stringify({ decision: 'skip', reason: `title type "${type}" does not change business behavior` }, null, 2));
    return;
  }

  const business = files.filter((file) => !isNonBusiness(file.path));
  if (business.length === 0) {
    console.log(JSON.stringify({ decision: 'skip', reason: 'every changed file is test, docs, config, deploy, style or asset' }, null, 2));
    return;
  }

  const brds = loadBrds(args.brdDir);
  const matched = new Map();
  const unmatched = [];
  const shared = [];
  for (const file of business) {
    const owners = brds.filter((brd) => brd.refs.some((ref) => refCovers(ref, file.path)));
    if (owners.length === 0) unmatched.push(file.path);
    if (owners.length > SHARED_FILE_OWNERS) {
      shared.push(file.path);
      continue;
    }
    for (const owner of owners) {
      if (!matched.has(owner.id)) matched.set(owner.id, { id: owner.id, file: owner.file, paths: [] });
      matched.get(owner.id).paths.push(file.path);
    }
  }

  const totalLines = business.reduce((sum, file) => sum + file.lines, 0);
  const isLarge = business.length > ASK_ABOVE_FILES || totalLines > ASK_ABOVE_LINES;
  console.log(
    JSON.stringify(
      {
        decision: isLarge ? 'ask' : 'update',
        businessFiles: business.length,
        businessLines: totalLines,
        brds: [...matched.values()].sort((a, b) => b.paths.length - a.paths.length),
        shared,
        unmatched,
      },
      null,
      2,
    ),
  );
}

main();
