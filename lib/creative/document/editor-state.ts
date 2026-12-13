import {
  assertCreativeDocument,
  layerByType,
  type CreativeDocument,
  type CreativeLayer,
  type CreativeRect,
} from "@/lib/creative/document/schema";
import { cloneCreativeDocumentForHistory } from "@/lib/creative/document/editor-model";
import { validateCreativeDocumentClient } from "@/lib/creative/document/validate-client";
import { ASPECT_DIMENSIONS, type AspectRatio } from "@/lib/creative/types";

export type CreativeHistory = {
  past: CreativeDocument[];
  present: CreativeDocument;
  future: CreativeDocument[];
};

export type CreativeEditorMutation =
  | { type: "box"; layerId: string; box: CreativeRect }
  | { type: "text"; layerId: string; text: string }
  | {
      type: "typography";
      layerId: string;
      fontSize?: number;
      fontWeight?: 400 | 500 | 700 | 800;
      align?: "start" | "middle" | "end";
      color?: string;
    }
  | { type: "visible"; layerId: string; visible: boolean }
  | { type: "locked"; layerId: string; locked: boolean }
  | { type: "reorder"; layerId: string; direction: "up" | "down" }
  | {
      type: "background";
      backgroundStyle?: string | null;
      backgroundPlateUrl?: string | null;
    }
  | {
      type: "product";
      productPhotoId: string;
      sku?: string | null;
      name?: string | null;
      assetRef: string;
      mimeType?: string | null;
      hasTransparency?: boolean | null;
    }
  | { type: "facts"; facts: string[] }
  | { type: "aspect"; aspectRatio: AspectRatio };

const HISTORY_LIMIT = 60;

export function createCreativeHistory(document: CreativeDocument): CreativeHistory {
  return {
    past: [],
    present: cloneCreativeDocumentForHistory(assertCreativeDocument(document)),
    future: [],
  };
}

export function commitCreativeHistory(
  history: CreativeHistory,
  next: CreativeDocument
): CreativeHistory {
  const present = cloneCreativeDocumentForHistory(assertCreativeDocument(next));
  return {
    past: [...history.past, cloneCreativeDocumentForHistory(history.present)].slice(
      -HISTORY_LIMIT
    ),
    present,
    future: [],
  };
}

export function undoCreativeHistory(history: CreativeHistory): CreativeHistory {
  const previous = history.past[history.past.length - 1];
  if (!previous) return history;
  return {
    past: history.past.slice(0, -1),
    present: cloneCreativeDocumentForHistory(previous),
    future: [cloneCreativeDocumentForHistory(history.present), ...history.future],
  };
}

export function redoCreativeHistory(history: CreativeHistory): CreativeHistory {
  const next = history.future[0];
  if (!next) return history;
  return {
    past: [...history.past, cloneCreativeDocumentForHistory(history.present)],
    present: cloneCreativeDocumentForHistory(next),
    future: history.future.slice(1),
  };
}

export function documentsEqual(a: CreativeDocument, b: CreativeDocument): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function clampBox(box: CreativeRect, width: number, height: number): CreativeRect {
  const w = Math.max(8, Math.min(box.w, width));
  const h = Math.max(8, Math.min(box.h, height));
  return {
    x: Math.max(0, Math.min(box.x, width - w)),
    y: Math.max(0, Math.min(box.y, height - h)),
    w,
    h,
  };
}

function roundBox(box: CreativeRect): CreativeRect {
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    w: Math.max(1, Math.round(box.w)),
    h: Math.max(1, Math.round(box.h)),
  };
}

export function preserveProductAspect(
  current: CreativeRect,
  next: CreativeRect
): CreativeRect {
  const aspect = current.w / Math.max(1, current.h);
  const widthDriven = Math.abs(next.w - current.w) >= Math.abs(next.h - current.h);
  if (widthDriven) {
    const w = Math.max(8, next.w);
    return { ...next, w, h: Math.max(8, w / aspect) };
  }
  const h = Math.max(8, next.h);
  return { ...next, h, w: Math.max(8, h * aspect) };
}

function withValidation(document: CreativeDocument): CreativeDocument {
  const { issues } = validateCreativeDocumentClient(document);
  return {
    ...document,
    provenance: {
      ...document.provenance,
      updatedAt: new Date().toISOString(),
    },
    validation: {
      ...document.validation,
      issues,
      passed: issues.every((issue) => issue.severity !== "error"),
    },
  };
}

function syncCopy(document: CreativeDocument): CreativeDocument {
  const headline = layerByType(document, "headline");
  const supporting = layerByType(document, "supporting");
  const cta = layerByType(document, "cta");
  const facts = layerByType(document, "facts");
  return {
    ...document,
    copy: {
      headline:
        headline && headline.type === "headline"
          ? headline.payload.text.trim() || document.copy.headline
          : document.copy.headline,
      supportingText:
        supporting && supporting.type === "supporting"
          ? supporting.payload.text
          : document.copy.supportingText,
      callToAction:
        cta && cta.type === "cta" ? cta.payload.text : document.copy.callToAction,
      verifiedProductFacts:
        facts && facts.type === "facts"
          ? facts.payload.facts
          : document.copy.verifiedProductFacts,
    },
  };
}

function canReorder(layer: CreativeLayer): boolean {
  return layer.type !== "background" && layer.type !== "logo";
}

export function applyCreativeEditorMutation(
  current: CreativeDocument,
  mutation: CreativeEditorMutation
): CreativeDocument {
  const document = assertCreativeDocument(current);
  const { width, height } = document.canvas;
  let next: CreativeDocument = document;

  if (mutation.type === "box") {
    next = {
      ...document,
      layers: document.layers.map((layer) => {
        if (layer.id !== mutation.layerId || layer.locked) return layer;
        const box =
          layer.type === "product"
            ? preserveProductAspect(layer.box, mutation.box)
            : mutation.box;
        return { ...layer, box: clampBox(box, width, height) };
      }),
    };
  } else if (mutation.type === "text") {
    next = {
      ...document,
      layers: document.layers.map((layer) => {
        if (layer.id !== mutation.layerId || layer.locked) return layer;
        if (
          layer.type === "headline" ||
          layer.type === "supporting" ||
          layer.type === "cta"
        ) {
          return {
            ...layer,
            payload: { ...layer.payload, text: mutation.text },
          };
        }
        return layer;
      }),
    };
  } else if (mutation.type === "typography") {
    next = {
      ...document,
      layers: document.layers.map((layer) => {
        if (layer.id !== mutation.layerId || layer.locked) return layer;
        const typography = {
          fontSize: mutation.fontSize,
          fontWeight: mutation.fontWeight,
          align: mutation.align,
          color: mutation.color,
        };
        if (
          layer.type === "headline" ||
          layer.type === "supporting" ||
          layer.type === "cta"
        ) {
          return {
            ...layer,
            payload: {
              ...layer.payload,
              typography: {
                ...layer.payload.typography,
                fontSize: typography.fontSize ?? layer.payload.typography.fontSize,
                fontWeight:
                  typography.fontWeight ?? layer.payload.typography.fontWeight,
                align: typography.align ?? layer.payload.typography.align,
                color: typography.color ?? layer.payload.typography.color,
              },
            },
          };
        }
        if (layer.type === "facts") {
          return {
            ...layer,
            payload: {
              ...layer.payload,
              typography: {
                ...layer.payload.typography,
                fontSize: typography.fontSize ?? layer.payload.typography.fontSize,
                fontWeight:
                  typography.fontWeight ?? layer.payload.typography.fontWeight,
                align: typography.align ?? layer.payload.typography.align,
                color: typography.color ?? layer.payload.typography.color,
              },
            },
          };
        }
        return layer;
      }),
    };
  } else if (mutation.type === "visible") {
    next = {
      ...document,
      layers: document.layers.map((layer) =>
        layer.id === mutation.layerId
          ? { ...layer, visible: mutation.visible }
          : layer
      ),
    };
  } else if (mutation.type === "locked") {
    next = {
      ...document,
      layers: document.layers.map((layer) => {
        if (layer.id !== mutation.layerId) return layer;
        if (layer.type === "logo" || layer.type === "background") {
          return { ...layer, locked: true };
        }
        return { ...layer, locked: mutation.locked };
      }),
    };
  } else if (mutation.type === "reorder") {
    const ordered = [...document.layers].sort(
      (a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id)
    );
    const index = ordered.findIndex((layer) => layer.id === mutation.layerId);
    const target = ordered[index];
    if (index < 0 || !target || !canReorder(target) || target.locked) {
      return document;
    }
    const swapWith = mutation.direction === "up" ? index + 1 : index - 1;
    const other = ordered[swapWith];
    if (!other || !canReorder(other)) return document;
    const zIndex = target.zIndex;
    next = {
      ...document,
      layers: document.layers.map((layer) => {
        if (layer.id === target.id) return { ...layer, zIndex: other.zIndex };
        if (layer.id === other.id) return { ...layer, zIndex };
        return layer;
      }),
    };
  } else if (mutation.type === "background") {
    next = {
      ...document,
      assets: {
        ...document.assets,
        backgroundPlateUrl:
          mutation.backgroundPlateUrl === undefined
            ? document.assets.backgroundPlateUrl
            : mutation.backgroundPlateUrl,
      },
      layers: document.layers.map((layer) => {
        if (layer.type !== "background") return layer;
        const plate =
          mutation.backgroundPlateUrl === undefined
            ? layer.payload.assetRef
            : mutation.backgroundPlateUrl;
        return {
          ...layer,
          payload: {
            ...layer.payload,
            source: plate
              ? "photographic_plate"
              : mutation.backgroundStyle
                ? "programmatic"
                : layer.payload.source,
            assetRef: plate ?? null,
            backgroundStyle:
              mutation.backgroundStyle === undefined
                ? layer.payload.backgroundStyle
                : mutation.backgroundStyle,
          },
        };
      }),
    };
  } else if (mutation.type === "product") {
    next = {
      ...document,
      productionMode: "protected_product",
      assets: {
        ...document.assets,
        productPhotoId: mutation.productPhotoId,
        productPhotoUrl: mutation.assetRef,
      },
      layers: document.layers.map((layer) => {
        if (layer.type !== "product") return layer;
        return {
          ...layer,
          payload: {
            ...layer.payload,
            productPhotoId: mutation.productPhotoId,
            sku: mutation.sku ?? layer.payload.sku,
            name: mutation.name ?? layer.payload.name,
            assetRef: mutation.assetRef,
            mimeType: mutation.mimeType ?? layer.payload.mimeType,
            hasTransparency:
              mutation.hasTransparency ?? layer.payload.hasTransparency,
          },
        };
      }),
    };
  } else if (mutation.type === "facts") {
    const facts = mutation.facts.map((fact) => fact.trim()).filter(Boolean);
    next = {
      ...document,
      copy: { ...document.copy, verifiedProductFacts: facts },
      layers: document.layers.map((layer) => {
        if (layer.type !== "facts") return layer;
        return {
          ...layer,
          payload: { ...layer.payload, facts, verified: true },
        };
      }),
    };
  } else if (mutation.type === "aspect") {
    if (mutation.aspectRatio === document.aspectRatio) {
      return document;
    }
    const nextCanvas = ASPECT_DIMENSIONS[mutation.aspectRatio];
    const scaleX = nextCanvas.width / document.canvas.width;
    const scaleY = nextCanvas.height / document.canvas.height;
    const fontScale = Math.min(scaleX, scaleY);
    next = {
      ...document,
      aspectRatio: mutation.aspectRatio,
      canvas: { width: nextCanvas.width, height: nextCanvas.height },
      layers: document.layers.map((layer) => {
        const scaled =
          layer.type === "background"
            ? { x: 0, y: 0, w: nextCanvas.width, h: nextCanvas.height }
            : {
                x: layer.box.x * scaleX,
                y: layer.box.y * scaleY,
                w: layer.box.w * scaleX,
                h: layer.box.h * scaleY,
              };
        const rounded = roundBox(scaled);
        const box = clampBox(
          layer.type === "product"
            ? {
                ...rounded,
                h: Math.max(1, Math.round(rounded.w * (layer.box.h / Math.max(1, layer.box.w)))),
              }
            : rounded,
          nextCanvas.width,
          nextCanvas.height
        );
        if (
          layer.type === "headline" ||
          layer.type === "supporting" ||
          layer.type === "cta" ||
          layer.type === "facts"
        ) {
          return {
            ...layer,
            box,
            payload: {
              ...layer.payload,
              typography: {
                ...layer.payload.typography,
                fontSize: Math.max(
                  layer.payload.typography.minFontSize,
                  Math.round(layer.payload.typography.fontSize * fontScale)
                ),
              },
            },
          } as CreativeLayer;
        }
        return { ...layer, box };
      }),
    };
  }

  return withValidation(syncCopy(assertCreativeDocument(next)));
}

export function nudgeLayer(
  document: CreativeDocument,
  layerId: string,
  dx: number,
  dy: number
): CreativeDocument {
  const layer = document.layers.find((item) => item.id === layerId);
  if (!layer || layer.locked) return document;
  return applyCreativeEditorMutation(document, {
    type: "box",
    layerId,
    box: { ...layer.box, x: layer.box.x + dx, y: layer.box.y + dy },
  });
}
