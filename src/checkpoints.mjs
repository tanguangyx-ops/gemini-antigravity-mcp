/**
 * Automatic Pre-Mutation Checkpoints & 1-Click Rollback Store
 * Captures file state before write_file, edit_file, apply_patch, write_binary_base64, or delete_path
 * so bad AI edits can be reverted atomically via MCP tool or the local /ui console.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_CHECKPOINTS = 60;
const MAX_FILE_BYTES = 16 * 1024 * 1024;

export class CheckpointManager {
  constructor(dataDir) {
    this.rootDir = path.join(dataDir, 'checkpoints');
    this.indexPath = path.join(this.rootDir, 'index.json');
    fs.mkdirSync(this.rootDir, { recursive: true });
    this.entries = this._loadIndex();
  }

  _loadIndex() {
    try {
      if (fs.existsSync(this.indexPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  }

  _saveIndex() {
    const tmp = `${this.indexPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.entries, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, this.indexPath);
  }

  _prune() {
    while (this.entries.length > MAX_CHECKPOINTS) {
      const oldest = this.entries.pop();
      if (oldest?.id) {
        try { fs.rmSync(path.join(this.rootDir, oldest.id), { recursive: true, force: true }); } catch {}
      }
    }
  }

  capture(toolName, filePaths, note = '') {
    const uniquePaths = [...new Set((filePaths || []).filter((p) => typeof p === 'string' && p.trim()))];
    if (uniquePaths.length === 0) return null;

    const id = `cp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const snapDir = path.join(this.rootDir, id);
    fs.mkdirSync(snapDir, { recursive: true });

    const files = [];
    for (let idx = 0; idx < uniquePaths.length; idx++) {
      const target = uniquePaths[idx];
      let existed = false;
      let blobName = null;
      let size = 0;
      try {
        if (fs.existsSync(target) && fs.statSync(target).isFile()) {
          const st = fs.statSync(target);
          existed = true;
          size = st.size;
          if (st.size <= MAX_FILE_BYTES) {
            blobName = `f_${idx}.bin`;
            fs.copyFileSync(target, path.join(snapDir, blobName));
          }
        }
      } catch {}
      files.push({ path: target, existed, blobName, size });
    }

    const record = {
      id,
      ts: new Date().toISOString(),
      tool: toolName,
      note: String(note || '').slice(0, 140),
      rolledBack: false,
      files,
    };
    this.entries.unshift(record);
    this._prune();
    this._saveIndex();
    return record;
  }

  list(limit = 20) {
    const n = Math.min(MAX_CHECKPOINTS, Math.max(1, Number(limit) || 20));
    return this.entries.slice(0, n).map((e) => ({
      id: e.id,
      ts: e.ts,
      tool: e.tool,
      note: e.note,
      rolledBack: Boolean(e.rolledBack),
      files: e.files.map((f) => ({ path: f.path, existed: f.existed, size: f.size })),
    }));
  }

  rollback(checkpointId) {
    const targetId = checkpointId || this.entries.find((e) => !e.rolledBack)?.id;
    if (!targetId) throw new Error('No checkpoints available to rollback');
    const rec = this.entries.find((e) => e.id === targetId);
    if (!rec) throw new Error(`Checkpoint not found: ${targetId}`);

    const snapDir = path.join(this.rootDir, rec.id);
    const restored = [];
    for (const f of rec.files) {
      if (f.existed) {
        if (!f.blobName) throw new Error(`Snapshot blob missing for oversized file: ${f.path}`);
        const srcBlob = path.join(snapDir, f.blobName);
        if (!fs.existsSync(srcBlob)) throw new Error(`Snapshot blob missing on disk: ${f.path}`);
        fs.mkdirSync(path.dirname(f.path), { recursive: true });
        const tmp = `${f.path}.rollback-${process.pid}.tmp`;
        fs.copyFileSync(srcBlob, tmp);
        fs.renameSync(tmp, f.path);
        restored.push({ path: f.path, action: 'restored' });
      } else {
        if (fs.existsSync(f.path)) {
          fs.unlinkSync(f.path);
          restored.push({ path: f.path, action: 'removed_created_file' });
        } else {
          restored.push({ path: f.path, action: 'already_absent' });
        }
      }
    }

    rec.rolledBack = true;
    rec.rolledBackAt = new Date().toISOString();
    this._saveIndex();
    return { ok: true, id: rec.id, tool: rec.tool, restored };
  }

  clear() {
    for (const e of this.entries) {
      try { fs.rmSync(path.join(this.rootDir, e.id), { recursive: true, force: true }); } catch {}
    }
    this.entries = [];
    this._saveIndex();
    return { ok: true, cleared: true };
  }
}
