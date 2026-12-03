/**
 * 写盘事务日志：记录本次落盘涉及文件的旧内容，失败时逆序回滚。
 *
 * 单个文件由传输层保证原子（临时文件 + rename），但一次保存通常要落盘多个文件
 * （workspace.yaml、model 分片、views 等），任一文件失败都会留下「一半新一半旧」
 * 的混合状态。这里用调用前的内存快照做补偿事务：回滚失败并不静默吞掉，
 * 而是把失败路径交由调用方汇总后抛给用户。
 */

export interface WriteJournalEntry {
  /** 规范化后的 `.arch` 相对路径 */
  readonly path: string;
  /** 写入前的磁盘内容；undefined 表示该文件此前不存在，回滚应删除 */
  readonly previousContent: string | undefined;
}

export interface WriteJournalIo {
  write(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export interface WriteRollbackFailure {
  readonly path: string;
  readonly message: string;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class WriteJournal {
  private readonly entries: WriteJournalEntry[] = [];
  private readonly recordedPaths = new Set<string>();

  /** 记录文件旧内容；同一路径只记录第一次（即本次事务开始前的真实状态） */
  public record(path: string, previousContent: string | undefined): void {
    if (this.recordedPaths.has(path)) return;
    this.recordedPaths.add(path);
    this.entries.push({ path, previousContent });
  }

  public get size(): number {
    return this.entries.length;
  }

  public get paths(): string[] {
    return this.entries.map((entry) => entry.path);
  }

  /** 逆序撤销已落盘的写入/删除，返回无法恢复的路径列表（不抛出） */
  public async rollback(io: WriteJournalIo): Promise<WriteRollbackFailure[]> {
    const failures: WriteRollbackFailure[] = [];
    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      const entry = this.entries[index];
      if (entry === undefined) continue;
      try {
        if (entry.previousContent === undefined) {
          await io.remove(entry.path);
        } else {
          await io.write(entry.path, entry.previousContent);
        }
      } catch (error) {
        failures.push({ path: entry.path, message: describeError(error) });
      }
    }
    return failures;
  }
}