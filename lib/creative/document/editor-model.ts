import type { CreativeDocument, CreativeLayer } from "@/lib/creative/document/schema";

/**
 * Phase 4B editor contract. The authoritative document remains CreativeDocument;
 * this view only exposes stable IDs, geometry, locks, and typed payloads for
 * selection, drag, resize, undo/redo, and property editing.
 */
export type CreativeEditorLayer = {
  id: string;
  type: CreativeLayer["type"];
  name: string;
  visible: boolean;
  locked: boolean;
  selectable: boolean;
  transformable: boolean;
  zIndex: number;
  box: CreativeLayer["box"];
  opacity: number;
  payload: CreativeLayer["payload"];
};

export function listEditorLayers(document: CreativeDocument): CreativeEditorLayer[] {
  return [...document.layers]
    .sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id))
    .map((layer) => ({
      id: layer.id,
      type: layer.type,
      name: layer.name,
      visible: layer.visible,
      locked: layer.locked,
      selectable: layer.visible,
      transformable: layer.visible && !layer.locked,
      zIndex: layer.zIndex,
      box: { ...layer.box },
      opacity: layer.opacity,
      payload: layer.payload,
    }));
}

export function cloneCreativeDocumentForHistory(
  document: CreativeDocument
): CreativeDocument {
  return structuredClone(document);
}
