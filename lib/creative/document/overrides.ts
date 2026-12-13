import type { CompositionDocumentOverrides, CompositionRect } from "@/lib/creative/types";
import {
  layerByType,
  type CreativeDocument,
  type CreativeRect,
} from "@/lib/creative/document/schema";

function renderBox(box: CreativeRect | null | undefined): CompositionRect | null {
  if (!box) return null;
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    w: Math.max(1, Math.round(box.w)),
    h: Math.max(1, Math.round(box.h)),
  };
}

export function documentToCompositionOverrides(
  document: CreativeDocument
): CompositionDocumentOverrides {
  const logo = layerByType(document, "logo");
  const product = layerByType(document, "product");
  const headline = layerByType(document, "headline");
  const supporting = layerByType(document, "supporting");
  const cta = layerByType(document, "cta");
  const facts = layerByType(document, "facts");

  return {
    logo: logo?.visible === false ? null : renderBox(logo?.box),
    product: product?.visible === false ? null : renderBox(product?.box),
    headline: renderBox(headline?.box),
    supporting: supporting?.visible === false ? null : renderBox(supporting?.box),
    cta: cta?.visible === false ? null : renderBox(cta?.box),
    factPanel: facts?.visible === false ? null : renderBox(facts?.box),
    headlineFontSize:
      headline && headline.type === "headline"
        ? headline.payload.typography.fontSize
        : undefined,
    supportingFontSize:
      supporting && supporting.type === "supporting"
        ? supporting.payload.typography.fontSize
        : undefined,
    ctaFontSize:
      cta && cta.type === "cta" ? cta.payload.typography.fontSize : undefined,
    hideLogo: logo ? !logo.visible : false,
    hideProduct: product ? !product.visible : true,
    hideHeadline: headline ? !headline.visible : false,
    hideSupporting: supporting ? !supporting.visible : true,
    hideCta: cta ? !cta.visible : true,
    hideFacts: facts ? !facts.visible : true,
  };
}
