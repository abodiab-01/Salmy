import crypto from 'node:crypto';
import {
  DEFAULT_VIRTUAL_SHARDS,
  type ShardNodeSnapshot,
} from './types.ts';

interface VirtualNodeEntry {
  hash: number;
  nodeId: string;
  vnodeIndex: number;
}

export interface LoadAwareScore {
  nodeId: string;
  ringRank: number;
  pressureScore: number;
  finalScore: number;
}

/**
 * Computes a stable unsigned 32-bit hash using SHA-256 so virtual shard placement
 * stays identical across restarts, CPU architectures, and Node.js versions.
 */
export function hashToRingPoint(key: string): number {
  const digest = crypto.createHash('sha256').update(key, 'utf8').digest();
  return digest.readUInt32BE(0);
}

/**
 * Consistent Hashing Ring with weighted Virtual Shards.
 * Supports dynamic node registration/removal and load-aware placement that considers
 * actual storage volume, active load, latency, and circuit-breaker health.
 */
export class ConsistentHashRing {
  private ring: VirtualNodeEntry[] = [];
  private nodeVnodes = new Map<string, number>();

  addNode(nodeId: string, virtualShardCount = DEFAULT_VIRTUAL_SHARDS, weight = 1): void {
    this.removeNode(nodeId);
    const effectiveVnodes = Math.max(16, Math.round(virtualShardCount * Math.max(0.2, weight)));
    this.nodeVnodes.set(nodeId, effectiveVnodes);

    for (let i = 0; i < effectiveVnodes; i += 1) {
      this.ring.push({
        hash: hashToRingPoint(`${nodeId}#vnode:${i}`),
        nodeId,
        vnodeIndex: i,
      });
    }
    this.ring.sort((a, b) => a.hash - b.hash || a.nodeId.localeCompare(b.nodeId));
  }

  removeNode(nodeId: string): void {
    if (!this.nodeVnodes.has(nodeId)) return;
    this.nodeVnodes.delete(nodeId);
    this.ring = this.ring.filter((entry) => entry.nodeId !== nodeId);
  }

  getNodeIds(): string[] {
    return Array.from(this.nodeVnodes.keys());
  }

  getVirtualShardCount(nodeId?: string): number {
    if (nodeId) return this.nodeVnodes.get(nodeId) ?? 0;
    return this.ring.length;
  }

  /**
   * Returns an ordered list of distinct physical nodes clockwise from the key hash.
   */
  getPreferenceList(key: string, maxNodes = 8): string[] {
    if (this.ring.length === 0) return [];
    const targetHash = hashToRingPoint(key);

    // Binary search for first entry with hash >= targetHash
    let lo = 0;
    let hi = this.ring.length - 1;
    let idx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (this.ring[mid].hash >= targetHash) {
        idx = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }

    const totalDistinct = Math.min(maxNodes, this.nodeVnodes.size);
    const seen = new Set<string>();
    const ordered: string[] = [];

    for (let step = 0; step < this.ring.length && ordered.length < totalDistinct; step += 1) {
      const entry = this.ring[(idx + step) % this.ring.length];
      if (!seen.has(entry.nodeId)) {
        seen.add(entry.nodeId);
        ordered.push(entry.nodeId);
      }
    }

    return ordered;
  }

  /**
   * Returns the canonical consistent-hash target node for a key (ignoring load),
   * useful for dry-run rebalance calculations.
   */
  getPrimaryNode(key: string, allowedNodeIds?: Set<string>): string | null {
    const prefs = this.getPreferenceList(key, this.nodeVnodes.size || 1);
    if (!allowedNodeIds) return prefs[0] ?? null;
    for (const id of prefs) {
      if (allowedNodeIds.has(id)) return id;
    }
    return null;
  }

  /**
   * Selects the best write target among currently healthy, non-draining nodes.
   * Balances consistent hashing locality with real storage size, active load,
   * write count, and EWMA latency so no single database fills up before others participate.
   */
  selectWriteTarget(
    key: string,
    candidates: ShardNodeSnapshot[],
    payloadBytes = 0
  ): { target: ShardNodeSnapshot | null; scores: LoadAwareScore[] } {
    const eligible = candidates.filter((node) => node.availableForWrite);
    if (eligible.length === 0) {
      return { target: null, scores: [] };
    }
    if (eligible.length === 1) {
      return {
        target: eligible[0],
        scores: [{ nodeId: eligible[0].config.id, ringRank: 0, pressureScore: 0, finalScore: 0 }],
      };
    }

    const eligibleMap = new Map(eligible.map((n) => [n.config.id, n]));
    const ringOrder = this.getPreferenceList(key, this.nodeVnodes.size || eligible.length);
    const rankedIds = ringOrder.filter((id) => eligibleMap.has(id));
    for (const node of eligible) {
      if (!rankedIds.includes(node.config.id)) rankedIds.push(node.config.id);
    }

    // Compute normalization denominators across eligible pool
    const avgBytes =
      eligible.reduce((sum, n) => sum + n.metrics.storageSizeBytes, 0) / eligible.length;
    const avgRecords =
      eligible.reduce((sum, n) => sum + n.metrics.recordCount, 0) / eligible.length;
    const avgWrites =
      eligible.reduce((sum, n) => sum + n.metrics.writes, 0) / eligible.length;
    const avgLatency =
      eligible.reduce((sum, n) => sum + Math.max(1, n.metrics.avgLatencyMs), 0) / eligible.length;

    const scores: LoadAwareScore[] = rankedIds.map((nodeId, rank) => {
      const node = eligibleMap.get(nodeId)!;
      const weight = Math.max(0.2, node.config.weight);

      const projectedBytes = node.metrics.storageSizeBytes + payloadBytes;
      const sizeRatio = avgBytes > 0 ? projectedBytes / avgBytes : 1;
      const recordRatio = avgRecords > 0 ? node.metrics.recordCount / avgRecords : 1;
      const writeRatio = avgWrites > 0 ? node.metrics.writes / avgWrites : 1;
      const latencyRatio = Math.max(1, node.metrics.avgLatencyMs) / Math.max(1, avgLatency);
      const activeLoadPenalty = node.metrics.activeConnections * 0.2;
      const degradedPenalty = node.status === 'degraded' ? 1.5 : 0;

      // Weighted pressure score (lower is better)
      const rawPressure =
        sizeRatio * 0.35 +
        recordRatio * 0.30 +
        writeRatio * 0.15 +
        latencyRatio * 0.20 +
        activeLoadPenalty +
        degradedPenalty;
      const pressureScore = rawPressure / weight;

      // Slight locality preference for primary ring slot, overridden whenever imbalance grows
      const ringBias = rank === 0 ? 0 : Math.min(0.18, rank * 0.06);
      const finalScore = pressureScore + ringBias;

      return { nodeId, ringRank: rank, pressureScore, finalScore };
    });

    scores.sort((a, b) => a.finalScore - b.finalScore || a.ringRank - b.ringRank);
    const chosen = eligibleMap.get(scores[0].nodeId) ?? eligible[0];
    return { target: chosen, scores };
  }
}
