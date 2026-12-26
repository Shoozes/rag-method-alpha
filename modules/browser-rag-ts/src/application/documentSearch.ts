import { RagEngine, type SearchOptions, type SearchScheduler } from "../core/retrieval/engine.js";
import type { RagRecord } from "../core/shared/types.js";
import { completeCitations, indexDocumentNames, resolveDocumentReferences } from "./documentReferences.js";

/** Keep the graph intact and cache at most one restricted search view. */
export function createDocumentSearch(records: readonly RagRecord[]) {
  const resolved = resolveDocumentReferences(records);
  const engine = new RagEngine(resolved);
  const full = { eligible: engine.records, lookup: indexDocumentNames(resolved), references: new Map<string, readonly string[]>() };
  let scoped: typeof full | undefined;

  function viewFor(eligible: readonly RagRecord[]) {
    if (eligible.length === full.eligible.length) return full;
    const cached = scoped;
    if (cached && cached.eligible.length === eligible.length && eligible.every((record, i) => record === cached.eligible[i])) {
      return cached;
    }
    // Resolve from the original links. A hidden file may have won a wiki
    // lookup, so dropping its resolved ID alone would lose the visible match.
    const byId = new Map(eligible.map((record) => [record.id, record]));
    const linked = resolveDocumentReferences(records.filter((record) => byId.has(record.id)));
    const references = new Map<string, readonly string[]>();
    for (const record of linked) {
      const prior = byId.get(record.id)!.references;
      if (prior.length !== record.references.length || prior.some((id, i) => id !== record.references[i])) {
        references.set(record.id, record.references);
      }
    }
    scoped = { eligible, lookup: indexDocumentNames(linked), references };
    return scoped;
  }

  function searchAsync(query: string, options: SearchOptions, scheduler: SearchScheduler) {
    return engine.searchAsync(query, options, scheduler, (eligible, { mode, topK, expand }) => {
      const { lookup, references } = viewFor(eligible);
      if (mode !== "keyword_only") return { references };
      const { sources, sections: priorities, preferred, citationAnchors } = lookup(
        query, expand ? engine.limits.max_reference_expansion : 0, topK,
      );
      for (const record of eligible) {
        const priority = sources.get(record.source_id);
        if (priority && !priorities.has(record.id)) priorities.set(record.id, priority);
      }
      return {
        references, priorities, preferences: { records: preferred, citationAnchors },
        ...(expand ? { filter: completeCitations } : {}),
      };
    });
  }

  return { records: engine.records, limits: engine.limits, searchAsync };
}
