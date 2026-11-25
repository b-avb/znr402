import { handleAlphaFeedRequest } from "@/lib/server/x402-merchant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleAlphaFeedRequest(request);
}

export async function POST(request: Request) {
  return handleAlphaFeedRequest(request);
}
