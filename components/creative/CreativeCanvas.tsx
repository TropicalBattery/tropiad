"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Image as KonvaImage,
  Layer,
  Rect,
  Stage,
  Text,
  Transformer,
} from "react-konva";
import type Konva from "konva";

import type { CreativeDocument, CreativeLayer } from "@/lib/creative/document/schema";
import { listEditorLayers } from "@/lib/creative/document/editor-model";

type CreativeCanvasProps = {
  document: CreativeDocument;
  selectedId: string | null;
  zoom: number;
  fontsReady: boolean;
  onSelect: (layerId: string | null) => void;
  onChangeBox: (layerId: string, box: CreativeLayer["box"]) => void;
};

function useHtmlImage(url: string | null | undefined): HTMLImageElement | null {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!url) {
      setImage(null);
      return;
    }
    const img = new window.Image();
    img.crossOrigin = "anonymous";
    img.onload = () => setImage(img);
    img.onerror = () => setImage(null);
    img.src = url;
  }, [url]);
  return image;
}

function backgroundUrl(document: CreativeDocument): string | null {
  const background = document.layers.find((layer) => layer.type === "background");
  if (!background || background.type !== "background") return null;
  if (
    background.payload.source === "photographic_plate" &&
    background.payload.assetRef
  ) {
    return background.payload.assetRef;
  }
  if (background.payload.backgroundStyle) {
    return `/api/creative/backgrounds?style=${encodeURIComponent(
      background.payload.backgroundStyle
    )}&aspect=${encodeURIComponent(document.aspectRatio)}`;
  }
  return null;
}

export function CreativeCanvas({
  document,
  selectedId,
  zoom,
  fontsReady,
  onSelect,
  onChangeBox,
}: CreativeCanvasProps) {
  const transformerRef = useRef<Konva.Transformer>(null);
  const nodeRefs = useRef<Record<string, Konva.Node | null>>({});
  const layers = useMemo(() => listEditorLayers(document), [document]);
  const bgUrl = backgroundUrl(document);
  const bgImage = useHtmlImage(bgUrl);
  const logoLayer = document.layers.find((layer) => layer.type === "logo");
  const productLayer = document.layers.find((layer) => layer.type === "product");
  const logoImage = useHtmlImage(
    logoLayer && logoLayer.type === "logo" ? logoLayer.payload.assetRef : null
  );
  const productImage = useHtmlImage(
    productLayer && productLayer.type === "product" ? productLayer.payload.assetRef : null
  );

  useEffect(() => {
    const transformer = transformerRef.current;
    if (!transformer) return;
    const node = selectedId ? nodeRefs.current[selectedId] : null;
    transformer.nodes(node ? [node] : []);
    transformer.getLayer()?.batchDraw();
  }, [selectedId, document]);

  const selected = layers.find((layer) => layer.id === selectedId);
  const keepRatio = selected?.type === "product";

  return (
    <div className="overflow-auto rounded-xl border border-border-subtle bg-[#111111] p-4">
      <Stage
        width={document.canvas.width * zoom}
        height={document.canvas.height * zoom}
        scaleX={zoom}
        scaleY={zoom}
        onMouseDown={(event) => {
          if (event.target === event.target.getStage()) onSelect(null);
        }}
      >
        <Layer>
          <Rect
            x={0}
            y={0}
            width={document.canvas.width}
            height={document.canvas.height}
            fill={document.brandTokens.background}
          />
          {layers.map((layer) => {
            if (!layer.visible) return null;
            const common = {
              id: layer.id,
              x: layer.box.x,
              y: layer.box.y,
              width: layer.box.w,
              height: layer.box.h,
              opacity: layer.opacity,
              draggable: layer.transformable,
              listening: layer.selectable,
              onClick: () => onSelect(layer.id),
              onTap: () => onSelect(layer.id),
              onDragEnd: (event: Konva.KonvaEventObject<DragEvent>) => {
                onChangeBox(layer.id, {
                  ...layer.box,
                  x: event.target.x(),
                  y: event.target.y(),
                });
              },
              onTransformEnd: (event: Konva.KonvaEventObject<Event>) => {
                const node = event.target;
                const scaleX = node.scaleX();
                const scaleY = node.scaleY();
                node.scaleX(1);
                node.scaleY(1);
                onChangeBox(layer.id, {
                  x: node.x(),
                  y: node.y(),
                  w: Math.max(8, node.width() * scaleX),
                  h: Math.max(8, node.height() * scaleY),
                });
              },
              ref: (node: Konva.Node | null) => {
                nodeRefs.current[layer.id] = node;
              },
            };

            if (layer.type === "background") {
              return bgImage ? (
                <KonvaImage
                  key={layer.id}
                  {...common}
                  image={bgImage}
                  listening
                />
              ) : (
                <Rect
                  key={layer.id}
                  {...common}
                  fill={document.brandTokens.secondary}
                />
              );
            }
            if (layer.type === "logo") {
              return logoImage ? (
                <KonvaImage key={layer.id} {...common} image={logoImage} />
              ) : (
                <Text
                  key={layer.id}
                  {...common}
                  text={document.brandTokens.companyName}
                  fontFamily={fontsReady ? "Roboto" : "sans-serif"}
                  fontStyle="800"
                  fontSize={22}
                  fill={document.brandTokens.textOnDark}
                />
              );
            }
            if (layer.type === "product" && productImage) {
              return <KonvaImage key={layer.id} {...common} image={productImage} />;
            }
            if (
              layer.type === "headline" ||
              layer.type === "supporting" ||
              layer.type === "cta"
            ) {
              const payload = layer.payload as {
                text: string;
                typography: {
                  fontSize: number;
                  fontWeight: number;
                  align: "start" | "middle" | "end";
                  color: string;
                };
              };
              return (
                <Text
                  key={layer.id}
                  {...common}
                  text={payload.text}
                  fontFamily={fontsReady ? "Roboto" : "sans-serif"}
                  fontStyle={String(payload.typography.fontWeight)}
                  fontSize={payload.typography.fontSize}
                  fill={payload.typography.color}
                  align={
                    payload.typography.align === "middle"
                      ? "center"
                      : payload.typography.align === "end"
                        ? "right"
                        : "left"
                  }
                  wrap="word"
                />
              );
            }
            if (layer.type === "facts") {
              const payload = layer.payload as { facts: string[]; typography: { fontSize: number; color: string } };
              return (
                <Text
                  key={layer.id}
                  {...common}
                  text={payload.facts.join("\n")}
                  fontFamily={fontsReady ? "Roboto" : "sans-serif"}
                  fontSize={payload.typography.fontSize}
                  fill={payload.typography.color}
                />
              );
            }
            if (layer.type === "shape") {
              const payload = layer.payload as { fill: string };
              return (
                <Rect
                  key={layer.id}
                  {...common}
                  fill={payload.fill}
                  cornerRadius={layer.box.h / 2}
                />
              );
            }
            return (
              <Rect
                key={layer.id}
                {...common}
                stroke="#ffffff"
                strokeWidth={1}
                dash={[6, 4]}
              />
            );
          })}
          <Transformer
            ref={transformerRef}
            rotateEnabled={false}
            keepRatio={keepRatio}
            enabledAnchors={
              selected?.transformable
                ? keepRatio
                  ? ["top-left", "top-right", "bottom-left", "bottom-right"]
                  : [
                      "top-left",
                      "top-right",
                      "bottom-left",
                      "bottom-right",
                      "middle-left",
                      "middle-right",
                      "top-center",
                      "bottom-center",
                    ]
                : []
            }
          />
        </Layer>
      </Stage>
    </div>
  );
}
