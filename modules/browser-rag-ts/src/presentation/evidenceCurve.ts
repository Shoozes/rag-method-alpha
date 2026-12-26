import { sampleLink } from "@ours/forcegraph-tsl/stage";

export interface EvidencePoint { readonly x: number; readonly y: number }

export function evidenceBend(linkId: string): number {
  let hash = 2166136261;
  for (let index = 0; index < linkId.length; index++) hash = Math.imul(hash ^ linkId.charCodeAt(index), 16777619);
  return (hash & 1) ? .09 : -.09;
}

/** A stable presentation curve between an existing relationship's endpoints. */
export function evidenceCurve(from: EvidencePoint, to: EvidencePoint, linkId: string): string | null {
  if (![from.x, from.y, to.x, to.y].every(Number.isFinite)) return null;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (!Number.isFinite(distance)) return null;
  if (distance < 0.01) return `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
  // SVG uses a uniform viewBox scale. Recover the quadratic control from the halfway sample.
  const bend = evidenceBend(linkId);
  const mid = sampleLink({ ...from, z: 0 }, { ...to, z: 0 }, .5, bend);
  const x = mid.x + (mid.x - from.x - dx * .5);
  const y = mid.y + (mid.y - from.y - dy * .5);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return `M ${from.x} ${from.y} Q ${x} ${y} ${to.x} ${to.y}`;
}
