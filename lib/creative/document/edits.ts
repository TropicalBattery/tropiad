import {
  assertCreativeDocument,
  type CreativeDocument,
  type CreativeRect,
} from "@/lib/creative/document/schema";
import { validateCreativeDocument } from "@/lib/creative/document/validate";

export type CreativeDocumentPatch = {
  expectedRevision: number;
  headline?: string;
  supportingText?: string | null;
  callToAction?: string | null;
  backgroundPlateUrl?: string | null;
  backgroundStyle?: string | null;
  productBox?: CreativeRect;
  headlineBox?: CreativeRect;
};

export class CreativeDocumentConflictError extends Error {
  readonly code = "revision_conflict";
  constructor(expected: number, actual: number) {
    super(
      `CreativeDocument revision conflict: expected ${expected}, current ${actual}. Reload before saving.`
    );
    this.name = "CreativeDocumentConflictError";
  }
}

function bump(document: CreativeDocument): CreativeDocument {
  return {
    ...document,
    revision: document.revision + 1,
    provenance: {
      ...document.provenance,
      updatedAt: new Date().toISOString(),
    },
  };
}

export function applyCreativeDocumentPatch(
  current: CreativeDocument,
  patch: CreativeDocumentPatch
): CreativeDocument {
  const document = assertCreativeDocument(current);
  if (document.revision !== patch.expectedRevision) {
    throw new CreativeDocumentConflictError(patch.expectedRevision, document.revision);
  }

  const nextLayers = document.layers.map((layer) => {
    if (layer.type === "headline" && (patch.headline || patch.headlineBox)) {
      return {
        ...layer,
        box: patch.headlineBox ?? layer.box,
        payload: {
          ...layer.payload,
          text: patch.headline ?? layer.payload.text,
        },
      };
    }
    if (layer.type === "supporting" && patch.supportingText !== undefined) {
      return {
        ...layer,
        payload: {
          ...layer.payload,
          text: patch.supportingText ?? "",
        },
      };
    }
    if (layer.type === "cta" && patch.callToAction !== undefined) {
      return {
        ...layer,
        payload: {
          ...layer.payload,
          text: patch.callToAction ?? "",
        },
      };
    }
    if (layer.type === "product" && patch.productBox) {
      return { ...layer, box: patch.productBox };
    }
    if (layer.type === "background") {
      return {
        ...layer,
        payload: {
          ...layer.payload,
          source: patch.backgroundPlateUrl
            ? "photographic_plate"
            : patch.backgroundStyle
              ? "programmatic"
              : layer.payload.source,
          assetRef:
            patch.backgroundPlateUrl === undefined
              ? layer.payload.assetRef
              : patch.backgroundPlateUrl,
          backgroundStyle:
            patch.backgroundStyle === undefined
              ? layer.payload.backgroundStyle
              : patch.backgroundStyle,
        },
      };
    }
    return layer;
  });

  const next = bump({
    ...document,
    copy: {
      ...document.copy,
      headline: patch.headline ?? document.copy.headline,
      supportingText:
        patch.supportingText === undefined
          ? document.copy.supportingText
          : patch.supportingText,
      callToAction:
        patch.callToAction === undefined
          ? document.copy.callToAction
          : patch.callToAction,
    },
    assets: {
      ...document.assets,
      backgroundPlateUrl:
        patch.backgroundPlateUrl === undefined
          ? document.assets.backgroundPlateUrl
          : patch.backgroundPlateUrl,
    },
    layers: nextLayers,
  });

  const { issues } = validateCreativeDocument(next);
  return {
    ...next,
    validation: {
      ...next.validation,
      issues,
      passed: issues.every((issue) => issue.severity !== "error"),
    },
  };
}
