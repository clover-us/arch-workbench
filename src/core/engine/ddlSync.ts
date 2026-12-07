import { ID_PATTERN } from '../schema/constants';
import type {
  BaseEntity,
  ColumnConstraint,
  Entity,
  EntityMember,
  Rect,
  Relation,
  TableEntity,
  TableSpec,
  ViewDocument,
  WorkspaceState,
} from '../schema/types';
import { measureCardBounds } from './router';

export interface DdlSyncResult {
  workspace: WorkspaceState;
  addedTables: string[];
  updatedTables: string[];
  addedForeignKeys: number;
}

interface ParsedForeignKey {
  sourceSchema: string;
  sourceTable: string;
  sourceColumn: string;
  targetSchema: string;
  targetTable: string;
  targetColumn: string;
}

interface ParsedColumn {
  name: string;
  dataType: string;
  constraints: ColumnConstraint[];
  defaultValue?: string;
}

interface ParsedTable {
  schemaName: string;
  name: string;
  columns: ParsedColumn[];
  compositeIndexes: string[][];
}

interface ParsedIndex {
  schemaName: string;
  tableName: string;
  columns: string[];
  unique: boolean;
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function stripQuotes(identifier: string): string {
  const trimmed = identifier.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith('`') && trimmed.endsWith('`'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (cleaned === '') return 'item';
  return /^[a-z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

function makeUniqueValidId(
  prefix: string,
  slug: string,
  usedIds: ReadonlySet<string>,
): string {
  const baseRaw = `${prefix}${slug}`.slice(0, 60);
  const base = ID_PATTERN.test(baseRaw) ? baseRaw : `${prefix}item`;
  if (!usedIds.has(base)) return base;

  let suffix = 2;
  while (suffix < 10000) {
    const candidate = `${base.slice(0, 58)}_${suffix}`;
    if (!usedIds.has(candidate) && ID_PATTERN.test(candidate)) {
      return candidate;
    }
    suffix += 1;
  }
  return `${prefix}id_${Date.now() % 100000}`;
}

/**
 * 剥离 PostgreSQL/MySQL 单行注释（--）与块注释（/* ... *\/），同时保护单引号、双引号与反引号内容
 */
function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;

  while (i < sql.length) {
    const ch = sql[i] ?? '';
    const next = sql[i + 1] ?? '';

    if (inSingleQuote) {
      out += ch;
      if (ch === "'" && next === "'") {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") inSingleQuote = false;
      i += 1;
      continue;
    }

    if (inDoubleQuote) {
      out += ch;
      if (ch === '"') inDoubleQuote = false;
      i += 1;
      continue;
    }

    if (inBacktick) {
      out += ch;
      if (ch === '`') inBacktick = false;
      i += 1;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '`') {
      inBacktick = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < sql.length && sql[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * 将 SQL 单引号字符串字面量内部替换为空格（保持原字符串长度不变），
 * 防止如 `DEFAULT 'NOT NULL'` 或 `DEFAULT 'UNIQUE'` 误触约束关键字正则。
 */
function maskSqlStringLiterals(input: string): string {
  let out = '';
  let i = 0;
  let inSingleQuote = false;
  while (i < input.length) {
    const ch = input[i] ?? '';
    const next = input[i + 1] ?? '';
    if (inSingleQuote) {
      if (ch === "'" && next === "'") {
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = false;
        out += "'";
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      out += "'";
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i] ?? '';
    const next = input[i + 1] ?? '';

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i += 1;
        continue;
      }
      if (ch === "'") inSingleQuote = false;
      continue;
    }

    if (inDoubleQuote) {
      current += ch;
      if (ch === '"') inDoubleQuote = false;
      continue;
    }

    if (inBacktick) {
      current += ch;
      if (ch === '`') inBacktick = false;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      current += ch;
      continue;
    }

    if (ch === '`') {
      inBacktick = true;
      current += ch;
      continue;
    }

    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;

    if (ch === delimiter && depth === 0) {
      const trimmed = current.trim();
      if (trimmed !== '') parts.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }

  const tail = current.trim();
  if (tail !== '') parts.push(tail);
  return parts;
}

function splitQualifiedName(rawName: string): { schemaName: string; tableName: string } {
  const parts = rawName.split('.');
  if (parts.length >= 2) {
    const schema = stripQuotes(parts[parts.length - 2] ?? 'public');
    const table = stripQuotes(parts[parts.length - 1] ?? '');
    return { schemaName: schema || 'public', tableName: table };
  }
  return { schemaName: 'public', tableName: stripQuotes(rawName) };
}

/**
 * 表匹配键：小写 schema + NUL + 小写表名。
 * NUL 不可能出现在 SQL 标识符中，因此 public.users 与 auth.users 不会互相覆盖，
 * 同时兼容 SQL 标识符大小写差异（如 PUBLIC.users 与 public.users）。
 * SQL 未显式写 schema 时，splitQualifiedName 已默认采用 'public'。
 */
function tableMatchKey(schemaName: string | undefined, tableName: string): string {
  return `${(schemaName ?? '').toLowerCase()}\u0000${tableName.toLowerCase()}`;
}

/**
 * 解析已有表：先按 schema 精确匹配；若 SQL 使用默认 public schema，
 * 而历史模型未写 schemaName（早期版本常见），则回退复用同名表，
 * 避免同一张表被重复导入成 users_2。
 */
function resolveExistingTable(
  tableByKey: Map<string, TableEntity>,
  schemaName: string | undefined,
  tableName: string,
): TableEntity | undefined {
  const key = tableMatchKey(schemaName, tableName);
  const exact = tableByKey.get(key);
  if (exact !== undefined) return exact;
  if ((schemaName ?? '').toLowerCase() === 'public') {
    const legacy = tableByKey.get(tableMatchKey(undefined, tableName));
    if (legacy !== undefined) {
      tableByKey.set(key, legacy);
      return legacy;
    }
  }
  return undefined;
}

function addConstraintUnique(list: ColumnConstraint[], c: ColumnConstraint): void {
  if (!list.includes(c)) {
    list.push(c);
  }
}

function addCompositeIndexUnique(indexes: string[][], cols: string[]): void {
  if (cols.length < 2) return;
  const key = cols.map((c) => c.toLowerCase()).join(',');
  const exists = indexes.some(
    (existing) => existing.map((c) => c.toLowerCase()).join(',') === key,
  );
  if (!exists) {
    indexes.push([...cols]);
  }
}

const COLUMN_STOP_KEYWORDS = new Set([
  'PRIMARY',
  'NOT',
  'NULL',
  'UNIQUE',
  'DEFAULT',
  'REFERENCES',
  'CHECK',
  'CONSTRAINT',
  'GENERATED',
  'COLLATE',
]);

function extractDefaultExpression(afterDefault: string): string {
  const trimmed = afterDefault.trimStart();
  if (trimmed === '') return '';

  // 单引号字面量 DEFAULT 'CREATED'
  if (trimmed.startsWith("'")) {
    let idx = 1;
    while (idx < trimmed.length) {
      if (trimmed[idx] === "'" && trimmed[idx + 1] === "'") {
        idx += 2;
        continue;
      }
      if (trimmed[idx] === "'") {
        idx += 1;
        break;
      }
      idx += 1;
    }
    return trimmed.slice(0, idx);
  }

  // 函数调用或标量值（如 now()、gen_random_uuid()、1、true）
  let depth = 0;
  let idx = 0;
  while (idx < trimmed.length) {
    const ch = trimmed[idx] ?? '';
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    else if (depth === 0 && /\s/.test(ch)) break;
    idx += 1;
  }
  return trimmed.slice(0, idx);
}

function parseColumnDefinition(
  clause: string,
  schemaName: string,
  tableName: string,
  foreignKeys: ParsedForeignKey[],
): ParsedColumn | null {
  const trimmed = clause.trim();
  if (trimmed === '') return null;

  // 提取列名（支持双引号与 MySQL 反引号标识符）
  const colMatch = /^("[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)\s+([\s\S]+)$/.exec(trimmed);
  if (colMatch === null) return null;

  const colName = stripQuotes(colMatch[1] ?? '');
  const rest = (colMatch[2] ?? '').trim();
  if (colName === '' || rest === '') return null;

  // 逐词解析 dataType（支持 varchar(32)、numeric(10, 2)、timestamp with time zone）
  let i = 0;
  let depth = 0;
  let typeEnd = 0;

  while (i < rest.length) {
    while (i < rest.length && /\s/.test(rest[i] ?? '')) i += 1;
    if (i >= rest.length) break;

    const wordStart = i;
    while (i < rest.length) {
      const ch = rest[i] ?? '';
      if (ch === '(') depth += 1;
      else if (ch === ')' && depth > 0) depth -= 1;
      else if (depth === 0 && /\s/.test(ch)) break;
      i += 1;
    }

    const token = rest.slice(wordStart, i);
    const upper = token.toUpperCase();
    if (typeEnd > 0 && COLUMN_STOP_KEYWORDS.has(upper)) {
      i = wordStart;
      break;
    }
    typeEnd = i;
  }

  const dataType = rest.slice(0, typeEnd).trim().replace(/\s+/g, ' ');
  const tail = rest.slice(typeEnd).trim();
  // 在屏蔽字符串字面量后的视图上做约束关键字匹配，避免 DEFAULT 'NOT NULL' / 'UNIQUE' 误判
  const maskedTail = maskSqlStringLiterals(tail);
  const constraints: ColumnConstraint[] = [];

  if (/\bPRIMARY\s+KEY\b/i.test(maskedTail)) {
    addConstraintUnique(constraints, 'PK');
  }
  if (/\bNOT\s+NULL\b/i.test(maskedTail)) {
    addConstraintUnique(constraints, 'NN');
  }
  if (/\bUNIQUE\b/i.test(maskedTail)) {
    addConstraintUnique(constraints, 'UQ');
  }

  // 解析行内 REFERENCES（支持双引号与反引号标识符）
  const refMatch =
    /\bREFERENCES\s+((?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)(?:\.(?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*))?)\s*(?:\(\s*("[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)\s*\))?/i.exec(
      maskedTail,
    );
  if (refMatch !== null) {
    addConstraintUnique(constraints, 'FK');
    const { schemaName: targetSchema, tableName: targetTable } = splitQualifiedName(
      refMatch[1] ?? '',
    );
    const targetCol = stripQuotes(refMatch[2] ?? 'id');
    if (targetTable !== '') {
      foreignKeys.push({
        sourceSchema: schemaName,
        sourceTable: tableName,
        sourceColumn: colName,
        targetSchema,
        targetTable,
        targetColumn: targetCol,
      });
    }
  }

  // 解析 DEFAULT 表达式：屏蔽 ON DELETE/UPDATE SET DEFAULT 后再定位列级 DEFAULT 索引，
  // 再从原始 tail 中提取字面量或函数表达式，保证字符串默认值不被掩码破坏
  let defaultValue: string | undefined;
  const maskedForDefault = maskedTail.replace(
    /\bON\s+(?:DELETE|UPDATE)\s+SET\s+DEFAULT\b/gi,
    (m) => ' '.repeat(m.length),
  );
  const defMatch = /\bDEFAULT\s+/i.exec(maskedForDefault);
  if (defMatch !== null) {
    const expr = extractDefaultExpression(tail.slice(defMatch.index + defMatch[0].length));
    if (expr !== '') {
      defaultValue = expr;
    }
  }

  const parsed: ParsedColumn = {
    name: colName,
    dataType: dataType || 'text',
    constraints,
  };
  if (defaultValue !== undefined) {
    parsed.defaultValue = defaultValue;
  }
  return parsed;
}

function parseCreateTableStatement(
  stmt: string,
  foreignKeys: ParsedForeignKey[],
): ParsedTable | null {
  const headerMatch =
    /^CREATE\s+(?:TEMP\s+|TEMPORARY\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)(?:\.(?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*))?)\s*\(/i.exec(
      stmt,
    );
  if (headerMatch === null) return null;

  const { schemaName, tableName } = splitQualifiedName(headerMatch[1] ?? '');
  if (tableName === '') return null;

  const openParenIdx = stmt.indexOf('(', headerMatch[0].length - 1);
  if (openParenIdx < 0) return null;

  // 匹配外层括号闭合位置（跳过单引号、双引号与反引号内容）
  let depth = 0;
  let closeParenIdx = -1;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let i = openParenIdx; i < stmt.length; i += 1) {
    const ch = stmt[i] ?? '';
    if (inSingle) {
      if (ch === "'" && stmt[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inBacktick) {
      if (ch === '`') inBacktick = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inBacktick = true;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        closeParenIdx = i;
        break;
      }
    }
  }
  if (closeParenIdx <= openParenIdx) return null;

  const body = stmt.slice(openParenIdx + 1, closeParenIdx);
  const clauses = splitTopLevel(body, ',');

  const columns: ParsedColumn[] = [];
  const compositeIndexes: string[][] = [];
  const tablePkCols: string[] = [];
  const tableUniqueSingleCols: string[] = [];

  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (clause === '') continue;

    // 剥离可选表级 CONSTRAINT <name> 前缀
    const strippedConstraint = clause.replace(
      /^CONSTRAINT\s+(?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)\s+/i,
      '',
    );

    // 表级 PRIMARY KEY (...)
    const pkMatch = /^PRIMARY\s+KEY\s*\(([^)]+)\)/i.exec(strippedConstraint);
    if (pkMatch !== null) {
      const cols = (pkMatch[1] ?? '')
        .split(',')
        .map((c) => stripQuotes(c))
        .filter((c) => c !== '');
      tablePkCols.push(...cols);
      continue;
    }

    // 表级 FOREIGN KEY (...) REFERENCES ...
    const fkMatch =
      /^FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+((?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)(?:\.(?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*))?)\s*(?:\(([^)]+)\))?/i.exec(
        strippedConstraint,
      );
    if (fkMatch !== null) {
      const srcCols = (fkMatch[1] ?? '')
        .split(',')
        .map((c) => stripQuotes(c))
        .filter((c) => c !== '');
      const { schemaName: targetSchema, tableName: tgtTable } = splitQualifiedName(
        fkMatch[2] ?? '',
      );
      const tgtCols = (fkMatch[3] ?? 'id')
        .split(',')
        .map((c) => stripQuotes(c))
        .filter((c) => c !== '');

      for (let k = 0; k < srcCols.length; k += 1) {
        const sc = srcCols[k];
        const tc = tgtCols[k] ?? tgtCols[0] ?? 'id';
        if (sc !== undefined && tgtTable !== '') {
          foreignKeys.push({
            sourceSchema: schemaName,
            sourceTable: tableName,
            sourceColumn: sc,
            targetSchema,
            targetTable: tgtTable,
            targetColumn: tc,
          });
        }
      }
      continue;
    }

    // 表级 UNIQUE (...)
    const uqMatch = /^UNIQUE\s*\(([^)]+)\)/i.exec(strippedConstraint);
    if (uqMatch !== null) {
      const cols = (uqMatch[1] ?? '')
        .split(',')
        .map((c) => stripQuotes(c))
        .filter((c) => c !== '');
      if (cols.length === 1 && cols[0] !== undefined) {
        tableUniqueSingleCols.push(cols[0]);
      } else if (cols.length > 1) {
        addCompositeIndexUnique(compositeIndexes, cols);
      }
      continue;
    }

    // 跳过表级 CHECK (...) / EXCLUDE (...)
    if (/^(CHECK|EXCLUDE)\b/i.test(strippedConstraint)) {
      continue;
    }

    const parsedCol = parseColumnDefinition(clause, schemaName, tableName, foreignKeys);
    if (parsedCol !== null) {
      columns.push(parsedCol);
    }
  }

  for (const pkCol of tablePkCols) {
    const target = columns.find((c) => c.name.toLowerCase() === pkCol.toLowerCase());
    if (target !== undefined) addConstraintUnique(target.constraints, 'PK');
  }
  for (const uqCol of tableUniqueSingleCols) {
    const target = columns.find((c) => c.name.toLowerCase() === uqCol.toLowerCase());
    if (target !== undefined) addConstraintUnique(target.constraints, 'UQ');
  }
  for (const fk of foreignKeys) {
    if (
      fk.sourceSchema.toLowerCase() !== schemaName.toLowerCase() ||
      fk.sourceTable.toLowerCase() !== tableName.toLowerCase()
    ) {
      continue;
    }
    const target = columns.find(
      (c) => c.name.toLowerCase() === fk.sourceColumn.toLowerCase(),
    );
    if (target !== undefined) addConstraintUnique(target.constraints, 'FK');
  }

  return { schemaName, name: tableName, columns, compositeIndexes };
}

function parseAlterTableForeignKeys(
  stmt: string,
  foreignKeys: ParsedForeignKey[],
): void {
  const headerMatch =
    /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?((?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)(?:\.(?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*))?)\s+([\s\S]+)$/i.exec(
      stmt,
    );
  if (headerMatch === null) return;
  const { schemaName, tableName } = splitQualifiedName(headerMatch[1] ?? '');
  if (tableName === '') return;

  const actions = splitTopLevel(headerMatch[2] ?? '', ',');
  for (const action of actions) {
    const addMatch =
      /^ADD\s+(?:CONSTRAINT\s+(?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+((?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)(?:\.(?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*))?)\s*(?:\(([^)]+)\))?/i.exec(
        action.trim(),
      );
    if (addMatch === null) continue;
    const srcCols = (addMatch[1] ?? '')
      .split(',')
      .map((c) => stripQuotes(c))
      .filter((c) => c !== '');
    const { schemaName: targetSchema, tableName: tgtTable } = splitQualifiedName(
      addMatch[2] ?? '',
    );
    const tgtCols = (addMatch[3] ?? 'id')
      .split(',')
      .map((c) => stripQuotes(c))
      .filter((c) => c !== '');
    for (let k = 0; k < srcCols.length; k += 1) {
      const sc = srcCols[k];
      const tc = tgtCols[k] ?? tgtCols[0] ?? 'id';
      if (sc !== undefined && tgtTable !== '') {
        foreignKeys.push({
          sourceSchema: schemaName,
          sourceTable: tableName,
          sourceColumn: sc,
          targetSchema,
          targetTable: tgtTable,
          targetColumn: tc,
        });
      }
    }
  }
}

function parseCreateIndexStatement(stmt: string): ParsedIndex | null {
  const match =
    /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)\s+ON\s+(?:ONLY\s+)?((?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*)(?:\.(?:"[^"]+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_$]*))?)\s*(?:USING\s+[a-zA-Z_][a-zA-Z0-9_]*\s*)?\(([^)]+)\)/i.exec(
      stmt,
    );
  if (match === null) return null;

  const unique = match[1] !== undefined && match[1].trim() !== '';
  const { schemaName, tableName } = splitQualifiedName(match[2] ?? '');
  const cols = (match[3] ?? '')
    .split(',')
    .map((part) => {
      const colToken = part.trim().split(/\s+/)[0] ?? '';
      return stripQuotes(colToken);
    })
    .filter((c) => c !== '');

  if (tableName === '' || cols.length === 0) return null;
  return { schemaName, tableName, columns: cols, unique };
}

function rectsOverlap(a: Rect, b: Rect, pad: number): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

function allocateNonOverlappingSlot(
  view: ViewDocument,
  modelEntities: Record<string, Entity>,
  newTable: TableEntity,
): { x: number; y: number } {
  const existingRects: Rect[] = [];
  for (const [nodeId, node] of Object.entries(view.nodes)) {
    const ent = modelEntities[nodeId];
    if (ent === undefined) continue;
    const measured = measureCardBounds(ent, node.x, node.y, 'detail', node.collapsed);
    existingRects.push({
      x: node.x,
      y: node.y,
      width: node.width ?? measured.width,
      height: node.height ?? measured.height,
    });
  }

  const probeBounds = measureCardBounds(newTable, 0, 0, 'detail', false);
  const startX = 120;
  const startY = 140;
  const colStep = 380;
  const rowStep = 280;
  const colsPerRow = 3;

  for (let row = 0; row < 50; row += 1) {
    for (let col = 0; col < colsPerRow; col += 1) {
      const x = startX + col * colStep;
      const y = startY + row * rowStep;
      const candidate: Rect = {
        x,
        y,
        width: probeBounds.width,
        height: probeBounds.height,
      };
      const collides = existingRects.some((r) => rectsOverlap(candidate, r, 32));
      if (!collides) {
        return { x, y };
      }
    }
  }

  return { x: startX, y: startY + existingRects.length * rowStep };
}

/**
 * 解析 PostgreSQL DDL 并以非破坏性方式增量合并至指定数据库与 ER 视图：
 * - 命中已有表名时复用原 Entity.id、原字段 id 与视图中既有坐标
 * - 新增表自动分配不重叠网格槽位
 * - 自动解析行内/表级 PK/FK/NN/UQ/DEFAULT 及单列/多列 CREATE [UNIQUE] INDEX
 */
export function syncSqlDdlToWorkspace(
  workspace: WorkspaceState,
  databaseEntityId: string,
  erViewId: string,
  sql: string,
): DdlSyncResult {
  const nextWorkspace = structuredClone(workspace);
  const cleanedSql = stripSqlComments(sql);
  const statements = splitTopLevel(cleanedSql, ';');

  const parsedTables: ParsedTable[] = [];
  const parsedIndexes: ParsedIndex[] = [];
  const parsedForeignKeys: ParsedForeignKey[] = [];

  for (const rawStmt of statements) {
    const stmt = rawStmt.trim();
    if (stmt === '') continue;

    if (/^CREATE\s+(?:TEMP\s+|TEMPORARY\s+|UNLOGGED\s+)?TABLE\b/i.test(stmt)) {
      const table = parseCreateTableStatement(stmt, parsedForeignKeys);
      if (table !== null) parsedTables.push(table);
    } else if (/^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(stmt)) {
      const idx = parseCreateIndexStatement(stmt);
      if (idx !== null) parsedIndexes.push(idx);
    } else if (/^ALTER\s+TABLE\b/i.test(stmt)) {
      parseAlterTableForeignKeys(stmt, parsedForeignKeys);
    }
  }

  // 同一 DDL 内若重复定义同名同 schema 的表，只保留最后一次定义（后者覆盖），
  // 使一次同步内的行为确定，避免重复语句把多份列定义合并成一张混合表。
  const parsedTableByKey = new Map<string, ParsedTable>();
  for (const table of parsedTables) {
    parsedTableByKey.set(tableMatchKey(table.schemaName, table.name), table);
  }
  parsedTables.length = 0;
  parsedTables.push(...parsedTableByKey.values());

  // 构建已占用全局 ID 集合
  const usedGlobalIds = new Set<string>([
    nextWorkspace.config.id,
    ...Object.keys(nextWorkspace.model.entities),
    ...Object.keys(nextWorkspace.model.relations),
    ...Object.keys(nextWorkspace.model.flows),
    ...Object.keys(nextWorkspace.model.adrs ?? {}),
    ...Object.keys(nextWorkspace.model.overlays ?? {}),
    ...Object.keys(nextWorkspace.views),
  ]);

  // 索引目标数据库下已存在的表（schema + 小写表名 -> TableEntity）
  // 优先精确匹配 parentId === databaseEntityId；若未指定数据库（''）或存在无父库表则复用同名表，杜绝重复扫描生成 _2/_3
  const tableByKey = new Map<string, TableEntity>();
  const targetParentId = databaseEntityId.trim() === '' ? undefined : databaseEntityId;
  for (const entity of Object.values(nextWorkspace.model.entities)) {
    if (entity.kind === 'table' && entity.parentId === targetParentId) {
      tableByKey.set(tableMatchKey(entity.spec?.schemaName, entity.name), entity);
    }
  }
  for (const entity of Object.values(nextWorkspace.model.entities)) {
    if (entity.kind !== 'table') continue;
    const key = tableMatchKey(entity.spec?.schemaName, entity.name);
    if (!tableByKey.has(key)) {
      if (targetParentId === undefined || entity.parentId === undefined) {
        tableByKey.set(key, entity);
      }
    }
  }

  // 把 CREATE INDEX 合并到刚解析的 ParsedTable 或已有表中
  for (const idx of parsedIndexes) {
    const idxKey = tableMatchKey(idx.schemaName, idx.tableName);
    const targetParsed = parsedTables.find(
      (t) => tableMatchKey(t.schemaName, t.name) === idxKey,
    );
    if (targetParsed !== undefined) {
      if (idx.columns.length === 1 && idx.columns[0] !== undefined) {
        const col = targetParsed.columns.find(
          (c) => c.name.toLowerCase() === idx.columns[0]?.toLowerCase(),
        );
        if (col !== undefined) {
          addConstraintUnique(col.constraints, 'IDX');
          if (idx.unique) addConstraintUnique(col.constraints, 'UQ');
        }
      } else if (idx.columns.length > 1) {
        addCompositeIndexUnique(targetParsed.compositeIndexes, idx.columns);
      }
      continue;
    }

    // 针对已存在但本次 SQL 仅追加了 CREATE INDEX 的表
    const existingTable = resolveExistingTable(tableByKey, idx.schemaName, idx.tableName);
    if (existingTable !== undefined) {
      if (
        targetParentId !== undefined &&
        (existingTable.parentId === undefined || existingTable.parentId.trim() === '')
      ) {
        existingTable.parentId = targetParentId;
      }
      if (idx.columns.length === 1 && idx.columns[0] !== undefined) {
        const member = existingTable.members?.find(
          (m) => m.name.toLowerCase() === idx.columns[0]?.toLowerCase(),
        );
        if (member !== undefined) {
          const cons = member.constraints ?? [];
          addConstraintUnique(cons, 'IDX');
          if (idx.unique) addConstraintUnique(cons, 'UQ');
          member.constraints = cons;
        }
      } else if (idx.columns.length > 1) {
        const spec: Partial<TableSpec> = existingTable.spec ?? {};
        const comp = spec.compositeIndexes ?? [];
        addCompositeIndexUnique(comp, idx.columns);
        spec.compositeIndexes = comp;
        existingTable.spec = spec;
      }
    }
  }

  const erView = nextWorkspace.views[erViewId];
  const addedTables: string[] = [];
  const updatedTables: string[] = [];

  for (const parsed of parsedTables) {
    const parsedKey = tableMatchKey(parsed.schemaName, parsed.name);
    const existing = resolveExistingTable(tableByKey, parsed.schemaName, parsed.name);

    if (existing !== undefined) {
      // 非破坏性更新：复用原 Entity.id、原字段 id 与原视图坐标。
      // 成员采用增量合并：本次 DDL 列出的列原地更新类型/nullable/default 等属性，
      // 新列追加，本次 DDL 未列出的旧列保留（绝不删除），避免旧 memberId 的 FK 悬空。
      const existingMembers = existing.members ?? [];
      const originalNames = new Set(existingMembers.map((m) => m.name.toLowerCase()));
      const parsedByName = new Map<string, ParsedColumn>();
      for (const col of parsed.columns) {
        parsedByName.set(col.name.toLowerCase(), col);
      }

      const nextMembers: EntityMember[] = existingMembers.map((member) => {
        const parsedCol = parsedByName.get(member.name.toLowerCase());
        if (parsedCol === undefined) return member;

        member.name = parsedCol.name;
        member.kind = 'column';
        member.dataType = parsedCol.dataType;
        if (parsedCol.constraints.length > 0) {
          member.constraints = [...parsedCol.constraints];
        } else {
          delete member.constraints;
        }
        if (parsedCol.defaultValue !== undefined) {
          member.defaultValue = parsedCol.defaultValue;
        } else {
          delete member.defaultValue;
        }
        // sensitive / description / contractRef 等既有标注保持不变
        return member;
      });

      const tableSlug = sanitizeSlug(parsed.name).slice(0, 12);
      const usedMemberIds = new Set<string>(existingMembers.map((m) => m.id));
      for (const col of parsed.columns) {
        const lowerColName = col.name.toLowerCase();
        if (originalNames.has(lowerColName)) continue;
        const memberId = makeUniqueValidId(
          `col_${tableSlug}_`,
          sanitizeSlug(col.name),
          usedMemberIds,
        );
        usedMemberIds.add(memberId);
        const member: EntityMember = {
          id: memberId,
          name: col.name,
          kind: 'column',
          dataType: col.dataType,
        };
        if (col.constraints.length > 0) {
          member.constraints = [...col.constraints];
        }
        if (col.defaultValue !== undefined) {
          member.defaultValue = col.defaultValue;
        }
        nextMembers.push(member);
        originalNames.add(lowerColName);
      }

      const nextSpec: Partial<TableSpec> = {
        ...existing.spec,
        schemaName: parsed.schemaName,
        tableKind: existing.spec?.tableKind ?? 'entity',
      };
      const mergedComposite = [...(existing.spec?.compositeIndexes ?? [])];
      for (const idxCols of parsed.compositeIndexes) {
        addCompositeIndexUnique(mergedComposite, idxCols);
      }
      if (mergedComposite.length > 0) {
        nextSpec.compositeIndexes = mergedComposite;
      }

      existing.members = nextMembers;
      existing.spec = nextSpec;
      if (
        targetParentId !== undefined &&
        (existing.parentId === undefined || existing.parentId.trim() === '')
      ) {
        existing.parentId = targetParentId;
      }
      updatedTables.push(parsed.name);

      // 若该表原本尚未出现在 ER 视图中，则为其补分配不重叠坐标；已存在则严禁覆盖坐标
      if (erView !== undefined && erView.nodes[existing.id] === undefined) {
        const slot = allocateNonOverlappingSlot(erView, nextWorkspace.model.entities, existing);
        erView.nodes[existing.id] = { x: slot.x, y: slot.y, pinned: true };
      }
      continue;
    }

    // 新增表实体
    const tableId = makeUniqueValidId('tbl_', sanitizeSlug(parsed.name), usedGlobalIds);
    usedGlobalIds.add(tableId);

    const tableSlug = sanitizeSlug(parsed.name).slice(0, 12);
    const usedMemberIds = new Set<string>();
    const members: EntityMember[] = parsed.columns.map((col) => {
      const colId = makeUniqueValidId(`col_${tableSlug}_`, sanitizeSlug(col.name), usedMemberIds);
      usedMemberIds.add(colId);
      const member: EntityMember = {
        id: colId,
        name: col.name,
        kind: 'column',
        dataType: col.dataType,
      };
      if (col.constraints.length > 0) {
        member.constraints = [...col.constraints];
      }
      if (col.defaultValue !== undefined) {
        member.defaultValue = col.defaultValue;
      }
      return member;
    });

    const spec: Partial<TableSpec> = {
      schemaName: parsed.schemaName,
      tableKind: 'entity',
    };
    if (parsed.compositeIndexes.length > 0) {
      spec.compositeIndexes = parsed.compositeIndexes.map((cols) => [...cols]);
    }

    const newTable: BaseEntity<'table'> = {
      id: tableId,
      kind: 'table',
      name: parsed.name,
      spec,
      members,
    };
    if (targetParentId !== undefined) {
      newTable.parentId = targetParentId;
    }

    nextWorkspace.model.entities[tableId] = newTable;
    tableByKey.set(parsedKey, newTable);
    addedTables.push(parsed.name);

    if (erView !== undefined) {
      const slot = allocateNonOverlappingSlot(erView, nextWorkspace.model.entities, newTable);
      erView.nodes[tableId] = { x: slot.x, y: slot.y, pinned: true };
    }
  }

  // 合并外键关系（foreign_key）：复用 resolveExistingTable，确保引用历史无 schemaName 旧表的外键不丢失
  let addedForeignKeys = 0;
  for (const fk of parsedForeignKeys) {
    const srcTable = resolveExistingTable(tableByKey, fk.sourceSchema, fk.sourceTable);
    const tgtTable = resolveExistingTable(tableByKey, fk.targetSchema, fk.targetTable);
    if (srcTable === undefined || tgtTable === undefined) continue;

    const srcMember = srcTable.members?.find(
      (m) => m.name.toLowerCase() === fk.sourceColumn.toLowerCase(),
    );
    const tgtMember = tgtTable.members?.find(
      (m) => m.name.toLowerCase() === fk.targetColumn.toLowerCase(),
    );
    if (srcMember === undefined || tgtMember === undefined) continue;

    // 确保源列标有 FK 约束
    const srcCons = srcMember.constraints ?? [];
    addConstraintUnique(srcCons, 'FK');
    srcMember.constraints = srcCons;

    const alreadyExists = Object.values(nextWorkspace.model.relations).some(
      (rel) =>
        rel.kind === 'foreign_key' &&
        rel.source.entityId === srcTable.id &&
        rel.source.memberId === srcMember.id &&
        rel.target.entityId === tgtTable.id &&
        rel.target.memberId === tgtMember.id,
    );
    if (alreadyExists) continue;

    const relSlug = `${sanitizeSlug(srcTable.name).slice(0, 16)}_${sanitizeSlug(srcMember.name).slice(0, 16)}_${sanitizeSlug(tgtTable.name).slice(0, 16)}`;
    const relId = makeUniqueValidId('rel_fk_', relSlug, usedGlobalIds);
    usedGlobalIds.add(relId);

    const newRel: Relation = {
      id: relId,
      kind: 'foreign_key',
      source: { entityId: srcTable.id, memberId: srcMember.id },
      target: { entityId: tgtTable.id, memberId: tgtMember.id },
      cardinality: 'N:1',
    };
    nextWorkspace.model.relations[relId] = newRel;
    addedForeignKeys += 1;
  }

  return {
    workspace: nextWorkspace,
    addedTables,
    updatedTables,
    addedForeignKeys,
  };
}

/**
 * 将指定数据库下的 ER 表按外键依赖拓扑排序（主表先于子表）确定性反向导出为标准 PostgreSQL DDL
 */
export function exportDatabaseToSqlDdl(
  workspace: WorkspaceState,
  databaseEntityId: string,
): string {
  const tables: TableEntity[] = [];
  const tableById = new Map<string, TableEntity>();

  for (const entity of Object.values(workspace.model.entities)) {
    if (entity.kind === 'table' && entity.parentId === databaseEntityId) {
      tables.push(entity);
      tableById.set(entity.id, entity);
    }
  }

  if (tables.length === 0) {
    return '-- 当前数据库下暂无可导出的表实体\n';
  }

  // 收集表之间的外键依赖：child(source) 依赖 parent(target) -> parent 必须排在 child 之前
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, Set<string>>();
  const fkBySourceCol = new Map<string, { targetTableName: string; targetColName: string }>();

  for (const tbl of tables) {
    inDegree.set(tbl.id, 0);
    dependents.set(tbl.id, new Set<string>());
  }

  const formatQualifiedTable = (tbl: TableEntity): string => {
    const schema = tbl.spec?.schemaName?.trim();
    if (schema !== undefined && schema !== '' && schema !== 'public') {
      return `${schema}.${tbl.name}`;
    }
    return tbl.name;
  };

  for (const relId of Object.keys(workspace.model.relations).sort(compareAscii)) {
    const rel = workspace.model.relations[relId];
    if (rel === undefined || rel.kind !== 'foreign_key') continue;
    const child = tableById.get(rel.source.entityId);
    const parent = tableById.get(rel.target.entityId);
    if (child === undefined || parent === undefined) continue;

    if (rel.source.memberId !== undefined && rel.target.memberId !== undefined) {
      const targetCol = parent.members?.find((m) => m.id === rel.target.memberId);
      if (targetCol !== undefined) {
        fkBySourceCol.set(`${child.id}:${rel.source.memberId}`, {
          targetTableName: formatQualifiedTable(parent),
          targetColName: targetCol.name,
        });
      }
    }

    if (child.id !== parent.id) {
      const deps = dependents.get(parent.id);
      if (deps !== undefined && !deps.has(child.id)) {
        deps.add(child.id);
        inDegree.set(child.id, (inDegree.get(child.id) ?? 0) + 1);
      }
    }
  }

  // Kahn 拓扑排序（同入度按表名 ASCII 升序保证确定性）
  const ready = tables
    .filter((t) => (inDegree.get(t.id) ?? 0) === 0)
    .sort((a, b) => compareAscii(a.name, b.name));

  const orderedTables: TableEntity[] = [];
  const emitted = new Set<string>();

  while (ready.length > 0) {
    const current = ready.shift();
    if (current === undefined) break;
    orderedTables.push(current);
    emitted.add(current.id);

    const nextIds = Array.from(dependents.get(current.id) ?? []).sort(compareAscii);
    for (const childId of nextIds) {
      const deg = (inDegree.get(childId) ?? 1) - 1;
      inDegree.set(childId, deg);
      if (deg === 0) {
        const childTable = tableById.get(childId);
        if (childTable !== undefined) {
          ready.push(childTable);
          ready.sort((a, b) => compareAscii(a.name, b.name));
        }
      }
    }
  }

  // 若存在循环外键，确定性补齐剩余表
  const remaining = tables
    .filter((t) => !emitted.has(t.id))
    .sort((a, b) => compareAscii(a.name, b.name));
  orderedTables.push(...remaining);

  const blocks: string[] = [];
  const dbName = workspace.model.entities[databaseEntityId]?.name ?? databaseEntityId;
  blocks.push(`-- Generated by ArchWeft from database: ${dbName} (${databaseEntityId})`);

  for (const tbl of orderedTables) {
    const columns = (tbl.members ?? []).filter((m) => m.kind === 'column');
    const pkColumns = columns.filter((c) => c.constraints?.includes('PK') ?? false);
    const isCompositePk = pkColumns.length > 1;

    const colLines: string[] = [];
    const indexStatements: string[] = [];

    const qualifiedTableName = formatQualifiedTable(tbl);

    for (const col of columns) {
      const tokens: string[] = [col.name, col.dataType ?? 'text'];
      const cons = col.constraints ?? [];

      if (!isCompositePk && cons.includes('PK')) {
        tokens.push('PRIMARY KEY');
      }
      if (cons.includes('UQ') && !cons.includes('PK')) {
        tokens.push('UNIQUE');
      }
      if (cons.includes('NN') && !cons.includes('PK')) {
        tokens.push('NOT NULL');
      }
      if (col.defaultValue !== undefined && col.defaultValue !== '') {
        tokens.push(`DEFAULT ${col.defaultValue}`);
      }

      const fkTarget = fkBySourceCol.get(`${tbl.id}:${col.id}`);
      if (fkTarget !== undefined) {
        tokens.push(`REFERENCES ${fkTarget.targetTableName}(${fkTarget.targetColName})`);
      }

      colLines.push(`  ${tokens.join(' ')}`);

      if (cons.includes('IDX')) {
        const uniqueKw = cons.includes('UQ') ? 'UNIQUE ' : '';
        indexStatements.push(
          `CREATE ${uniqueKw}INDEX idx_${sanitizeSlug(tbl.name)}_${sanitizeSlug(col.name)} ON ${qualifiedTableName} (${col.name});`,
        );
      }
    }

    if (isCompositePk) {
      colLines.push(`  PRIMARY KEY (${pkColumns.map((c) => c.name).join(', ')})`);
    }

    const compositeIndexes = tbl.spec?.compositeIndexes ?? [];
    for (const cols of compositeIndexes) {
      if (cols.length >= 2) {
        const slugCols = cols.map(sanitizeSlug).join('_');
        indexStatements.push(
          `CREATE INDEX idx_${sanitizeSlug(tbl.name)}_${slugCols} ON ${qualifiedTableName} (${cols.join(', ')});`,
        );
      }
    }

    const tableSql = `CREATE TABLE ${qualifiedTableName} (\n${colLines.join(',\n')}\n);`;
    blocks.push(
      indexStatements.length > 0
        ? `${tableSql}\n\n${indexStatements.join('\n')}`
        : tableSql,
    );
  }

  return `${blocks.join('\n\n')}\n`;
}
