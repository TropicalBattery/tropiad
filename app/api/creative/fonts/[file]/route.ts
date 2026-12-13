import { readFile } from "fs/promises";
import path from "path";

import { NextResponse } from "next/server";

import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError } from "@/lib/api/response";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ALLOWED = new Set([
  "Roboto-Regular.ttf",
  "Roboto-Medium.ttf",
  "Roboto-Bold.ttf",
  "Roboto-Black.ttf",
]);

type RouteContext = { params: { file: string } };

export async function GET(_request: Request, context: RouteContext) {
  const access = await requireAppSession("workspace.view");
  if (!access.ok) return access.response;
  const file = context.params.file;
  if (!ALLOWED.has(file)) {
    return apiError("Unknown font file.", 404);
  }
  const buffer = await readFile(path.join(process.cwd(), "assets", "fonts", file));
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "font/ttf",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
